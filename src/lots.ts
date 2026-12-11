import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { calculerCout } from "./cout.ts";
import { type ConversationDuMois, MOTIFS, type Motif } from "./mois.ts";
import { profilDe } from "./profils.ts";

// L’analyse d’un mois de conversations en lot (Message Batches). Rien ne
// presse : le bilan du mois se lit le lendemain. Un lot traite les requêtes en
// arrière-plan, la plupart en moins d’une heure (24 heures au plus), et chaque
// jeton coûte moitié prix. Le lot porte au plus 100 000 requêtes ou 256 Mo.
//
// Un lot par boutique : le profil utilisateur (src/profils.ts) s’applique au
// lot entier, et un lot ne doit porter que les requêtes d’un seul client final.

export const MODELE_ANALYSE = "claude-haiku-5-5";
export const PROMPT_RAISONS = readFileSync("prompts/raisons-de-contact.md", "utf8");

export const schemaRaison = z.object({
  raison: z.enum(MOTIFS),
  conseiller: z.boolean(),
  produit: z.string().nullable(),
  precision: z.string().nullable(),
});
export type Raison = z.infer<typeof schemaRaison>;

// La requête d’une conversation. Le prompt système, le même pour toutes, porte
// un point de cache d’une heure : un lot peut durer plus que les 5 minutes du
// cache par défaut, et dans un lot le cache se partage au mieux, sans garantie.
export function requeteAnalyse(conversation: ConversationDuMois): Anthropic.Messages.BatchCreateParams.Request {
  return {
    custom_id: conversation.id,
    params: {
      model: MODELE_ANALYSE,
      max_tokens: 1000,
      system: [{ type: "text", text: PROMPT_RAISONS, cache_control: { type: "ephemeral", ttl: "1h" } }],
      messages: [
        {
          role: "user",
          content: `<conversation>\n${conversation.messages.map((message) => `Client : ${message}`).join("\n")}\n</conversation>`,
        },
      ],
      output_config: { effort: "low", format: zodOutputFormat(schemaRaison) },
    },
  };
}

// Les lots envoyés, pour les suivre et lire leurs résultats plus tard
const fichierLots = () => process.env.IRIS_LOTS ?? "donnees/lots.json";
export interface LotEnvoye {
  boutique: string;
  id: string; // msgbatch_…
  requetes: number;
  envoyeLe: string;
}
export function lireLots(): LotEnvoye[] {
  const fichier = fichierLots();
  return existsSync(fichier) ? (JSON.parse(readFileSync(fichier, "utf8")) as LotEnvoye[]) : [];
}
function ajouterLot(lot: LotEnvoye) {
  const fichier = fichierLots();
  mkdirSync(dirname(fichier), { recursive: true });
  writeFileSync(fichier, `${JSON.stringify([...lireLots(), lot], null, 2)}\n`);
}

// Envoie un lot par boutique. limite : les premières conversations de chaque
// boutique seulement, pour un essai avant le mois entier.
export async function envoyerLots(anthropic: Anthropic, conversations: ConversationDuMois[], limite?: number) {
  const boutiques = [...new Set(conversations.map((conversation) => conversation.boutique))];
  const envoyes: LotEnvoye[] = [];
  for (const boutique of boutiques) {
    const siennes = conversations.filter((conversation) => conversation.boutique === boutique).slice(0, limite);
    const profil = profilDe(boutique);
    const lot = await anthropic.messages.batches.create({
      requests: siennes.map(requeteAnalyse),
      ...(profil && { user_profile_id: profil }),
    });
    const envoye = { boutique, id: lot.id, requetes: siennes.length, envoyeLe: lot.created_at };
    ajouterLot(envoye);
    envoyes.push(envoye);
  }
  return envoyes;
}

// Le bilan d’un ensemble de résultats : par raison, par boutique, la part qui
// demande un conseiller, les produits les plus cités, les « autre » précisés,
// et le coût, au prix du lot et à celui de requêtes une par une
export interface Bilan {
  analysees: number;
  enErreur: number; // errored, canceled, expired : non facturées, à relancer
  parBoutique: Record<string, Partial<Record<Motif, number>>>;
  parRaison: Partial<Record<Motif, number>>;
  conseiller: number;
  produits: Partial<Record<Motif, Record<string, number>>>;
  precisions: Record<string, number>;
  // Le nom d’un produit ou une précision tels qu’écrits la première fois, sous leur clé en minuscules
  noms: Record<string, string>;
  accord: number; // les conversations où la raison lue est celle qui les a fait écrire
  coutLot: number;
  coutDirect: number;
  jetons: { entree: number; ecriture: number; lecture: number; sortie: number };
}

export function nouveauBilan(): Bilan {
  return {
    analysees: 0,
    enErreur: 0,
    parBoutique: {},
    parRaison: {},
    conseiller: 0,
    produits: {},
    precisions: {},
    noms: {},
    accord: 0,
    coutLot: 0,
    coutDirect: 0,
    jetons: { entree: 0, ecriture: 0, lecture: 0, sortie: 0 },
  };
}

const compter = <K extends string>(compte: Partial<Record<K, number>>, cle: K) => {
  compte[cle] = (compte[cle] ?? 0) + 1;
};

// Ajoute un résultat du lot au bilan. La sortie est du JSON conforme au schéma
// (sortie structurée) : on la relit avec le même schéma Zod.
// Le nom d’un produit sans son article ni son possessif, apostrophes unifiées :
// Claude le rend « avec les mots du client »
export function sansArticle(produit: string): string {
  return produit
    .trim()
    .replace(/'/g, "’")
    .replace(/^(?:(?:le|la|les|un|une|des|mon|ma|mes|du|de la|votre|vos|notre|nos|cette|ce|cet)\s+|l’)/i, "");
}

export function ajouterResultat(
  bilan: Bilan,
  resultat: Anthropic.Messages.MessageBatchIndividualResponse,
  conversation: ConversationDuMois | undefined,
) {
  if (resultat.result.type !== "succeeded") {
    bilan.enErreur += 1;
    return;
  }
  const { message } = resultat.result;
  const { usage } = message;
  bilan.coutLot += calculerCout(MODELE_ANALYSE, usage, { lot: true });
  bilan.coutDirect += calculerCout(MODELE_ANALYSE, usage);
  bilan.jetons.entree += usage.input_tokens;
  bilan.jetons.ecriture += usage.cache_creation_input_tokens ?? 0;
  bilan.jetons.lecture += usage.cache_read_input_tokens ?? 0;
  bilan.jetons.sortie += usage.output_tokens;
  const texte = message.content.find((bloc) => bloc.type === "text")?.text;
  const lu = texte ? schemaRaison.safeParse(JSON.parse(texte)) : undefined;
  if (!lu?.success) {
    bilan.enErreur += 1;
    return;
  }
  const raison = lu.data;
  bilan.analysees += 1;
  const boutique = conversation?.boutique ?? resultat.custom_id.replace(/-\d+$/, "");
  compter(bilan.parRaison, raison.raison);
  bilan.parBoutique[boutique] ??= {};
  compter(bilan.parBoutique[boutique], raison.raison);
  if (raison.conseiller) bilan.conseiller += 1;
  if (raison.produit) {
    // « La lampe Dune », « ma lampe dune » et « une lampe Dune » comptent ensemble
    const nom = sansArticle(raison.produit);
    const cle = nom.toLowerCase();
    bilan.noms[cle] ??= nom;
    bilan.produits[raison.raison] ??= {};
    compter(bilan.produits[raison.raison] as Record<string, number>, cle);
  }
  if (raison.raison === "autre" && raison.precision) {
    const precision = raison.precision.trim().replace(/'/g, "’");
    const cle = precision.toLowerCase();
    bilan.noms[cle] ??= precision;
    compter(bilan.precisions, cle);
  }
  if (conversation && conversation.motifEcrit === raison.raison) bilan.accord += 1;
}
