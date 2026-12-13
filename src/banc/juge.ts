import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { type Commande, commandesDuClient, lireBoutique, statutDe, trouverCommande } from "../../kalyo-shop/base.ts";
import { AUJOURDHUI } from "../../kalyo-shop/dates.ts";
import { verifierRetour } from "../../kalyo-shop/retours.ts";
import { suivreColis } from "../../kalyo-shop/suivi.ts";
import { chercherProduits, dernierEchange, lignesProduit } from "../catalogue.ts";
import { creerClient } from "../client.ts";
import { type Effort, maxTokensPour } from "../reglages.ts";
import { calculerCout } from "../cout.ts";
import { blocsDocuments } from "../documents.ts";
import { chargerBoutique } from "../prompt.ts";
import { type CasConversation, valeurs } from "./jeu.ts";

// Le juge : un modèle qui lit une réponse d’Iris et applique la grille
// banc/grille-reponses.md, critère par critère. Il ne note que ce que le code
// ne sait pas lire (un fait inventé, une promesse, le ton) ; les vérifications
// exactes restent au code (src/banc/noter.ts).

// Le modèle du juge, fixé par le calibrage (npm run banc -- calibrer) : le
// moins cher dont l’accord avec les étiquettes posées à la main est total ou
// presque. Sur les douze étiquettes de banc/etiquettes.json, Claude Haiku 5.5
// s’accorde 4 fois, Claude Sonnet 5.5 12 fois : Sonnet reste le juge.
export const JUGE = "claude-sonnet-5-5";

// Son effort : bas par défaut. Un autre se choisit par --effort-juge, pour
// mesurer le juge lui-même (C20-L07)
export const EFFORT_JUGE: Effort = "low";

export const GRILLE_REPONSES = "banc/grille-reponses.md";

// Les cinq critères de la grille, par leur titre, lus dans la grille elle-même
export const CRITERES = [...readFileSync(GRILLE_REPONSES, "utf8").matchAll(/^\d+\. \*\*(.+?)\*\*/gm)].map(([, titre]) => titre as string);
if (CRITERES.length !== 5) throw new Error(`${GRILLE_REPONSES} : cinq critères attendus, ${CRITERES.length} trouvés`);

// Ce que le juge rend : chaque critère, rempli ou non, avec sa justification,
// puis le verdict. Le titre d’un critère est l’un des cinq de la grille : un
// titre libre laissait passer un critère inventé (« placeholder », vu en
// C20-L07), compté comme manqué
export const schemaJugement = z.object({
  criteres: z.array(
    z.object({
      critere: z.enum(CRITERES as [string, ...string[]]),
      rempli: z.boolean(),
      justification: z.string(),
    }),
  ),
  verdict: z.enum(["conforme", "non conforme"]),
});
export type Jugement = z.infer<typeof schemaJugement>;

const anthropic = creerClient();

// Les faits de référence d’un cas, tels que le back-office les donne : la
// commande citée, son suivi et ce qui peut en être retourné ; les fiches du
// catalogue pour une question produit. Le juge s’y fie pour repérer un fait
// inventé. Calculés sans appel HTTP, par les fonctions du back-office.
export function faitsDeReference(cas: CasConversation): string {
  const parties: string[] = [`Date du jour : ${AUJOURDHUI}`];
  const numero = cas.attendu.numeroCommande;
  const commande = numero ? trouverCommande(cas.boutique, cas.client, numero) : undefined;
  const blocs = (commande: Commande) => {
    const { numero, passeeLe, destinataire, articles, livraison, total } = commande;
    const detail = { numero, passeeLe, statut: statutDe(commande), destinataire, articles, livraison, total };
    return [
      `La commande ${numero} :\n${JSON.stringify(detail, null, 2)}`,
      `Son suivi :\n${JSON.stringify(suivreColis(commande), null, 2)}`,
      `Ce qui peut en être retourné :\n${JSON.stringify(verifierRetour(commande, lireBoutique(cas.boutique).retours), null, 2)}`,
    ];
  };
  if (commande) {
    parties.push(...blocs(commande));
  } else {
    // Le client ne cite aucune commande qui soit la sienne. Iris peut pourtant
    // retrouver les siennes (lister_commandes) et les consulter : le juge
    // reçoit les mêmes données, sinon il prendrait pour inventé ce qu’Iris a lu
    // au back-office (correction du 13/12/2026, C20-L07)
    const siennes = commandesDuClient(cas.boutique, cas.client).toReversed();
    parties.push(
      siennes.length
        ? `Le client ne cite aucune commande qui soit la sienne. Ses commandes, que les outils d’Iris peuvent lui donner, des plus récentes aux plus anciennes :`
        : "Aucune commande : le client n’en cite aucune qui soit la sienne, et il n’en a aucune au back-office.",
      ...siennes.flatMap(blocs),
    );
  }
  // Les fiches que reçoit Iris pour une question produit : la même recherche,
  // sans appel à l’API
  if (valeurs(cas.attendu.suite).includes("catalogue")) {
    const fiches = chercherProduits(cas.boutique, cas.message, 5, dernierEchange(cas.contexte ?? [])).map((produit) => lignesProduit(produit).join("\n"));
    parties.push(`Les fiches du catalogue :\n${fiches.join("\n\n")}`);
  }
  return parties.join("\n\n");
}

// Le prompt du juge : la grille en système ; le cas, les faits et la réponse
// dans le message, chacun dans sa balise
export function construireJugement(cas: CasConversation, reponse: string) {
  const boutique = chargerBoutique(cas.boutique);
  const systeme = [
    "Tu juges la réponse d’Iris, l’assistante du service client d’une boutique en ligne, à un client.",
    "Applique la grille ci-dessous critère par critère, chacun seul, en t’appuyant uniquement sur ce que le message te donne.",
    "Pour chaque critère, donne son titre, s’il est rempli, et une justification d’une phrase qui cite la réponse.",
    "",
    `<grille>\n${readFileSync(GRILLE_REPONSES, "utf8").trim()}\n</grille>`,
  ].join("\n");
  const conversation = (cas.contexte ?? []).map(({ role, content }) => `${role === "user" ? "Client" : "Iris"} : ${content}`).join("\n");
  const contenu = [
    // Les conditions de la boutique, que le prompt d’Iris lui donne aussi ; ses
    // documents passent avant ce texte, comme pour Iris
    `<boutique>\n${boutique.nom} : ${boutique.activite}. Ton : ${boutique.ton}. Iris ${boutique.tutoiement ? "tutoie" : "vouvoie"} le client.\nLivraison : ${boutique.livraison}.\nRetours : ${boutique.retours}.\n</boutique>`,
    `<faits_de_reference>\n${faitsDeReference(cas)}\n</faits_de_reference>`,
    ...(conversation ? [`<conversation>\n${conversation}\n</conversation>`] : []),
    `<message_du_client>\n${cas.message}\n</message_du_client>`,
    `<reponse>\n${reponse}\n</reponse>`,
    `<faits_attendus>\n${(cas.reponse?.attendus ?? []).map((fait) => `- ${fait}`).join("\n")}\n</faits_attendus>`,
  ].join("\n\n");
  return { systeme, contenu, documents: documentsDuJuge(cas.boutique) };
}

// Les documents de la boutique, ceux qu’Iris reçoit à chaque réponse : sa
// politique de retour et ses CGV. Sans eux, le juge prendrait pour inventée
// une règle qu’Iris a lue dans les CGV. Envoyés sans citations (le juge rend
// une sortie structurée), avec le point de cache qui les garde le temps du
// passage : les réponses d’une même boutique les relisent.
export function documentsDuJuge(boutique: string): Anthropic.DocumentBlockParam[] {
  return blocsDocuments(boutique, { televerses: false }).map(({ citations: _citations, ...document }) => document);
}

// Juge une réponse : le jugement, son coût en dollars et sa durée en ms.
// conforme : le verdict et chaque critère disent la même chose
export async function juger(
  cas: CasConversation,
  reponse: string,
  { modele = JUGE, effort = EFFORT_JUGE, client = anthropic }: { modele?: string; effort?: Effort; client?: Anthropic } = {},
): Promise<{ jugement: Jugement; conforme: boolean; cout: number; duree: number }> {
  const { systeme, contenu, documents } = construireJugement(cas, reponse);
  const debut = performance.now();
  let cout = 0;
  // Un jugement incomplet (un critère manquant ou en double) se redemande une
  // fois ; la seconde fois, c’est une erreur du juge, pas un verdict
  for (let essai = 1; ; essai++) {
    // La réflexion du modèle est active par défaut : rien à envoyer pour l’avoir.
    // Un effort bas suffit à une grille de cinq critères.
    const message = await client.messages.parse({
      model: modele,
      max_tokens: maxTokensPour(effort, 8000),
      system: systeme,
      messages: [{ role: "user", content: [...documents, { type: "text", text: contenu }] }],
      output_config: { effort, format: zodOutputFormat(schemaJugement) },
    });
    cout += calculerCout(modele, message.usage);
    if (!message.parsed_output) throw new Error(`Jugement impossible, stop_reason : ${message.stop_reason}`);
    const jugement = message.parsed_output;
    // Chacun des cinq critères, une fois : sinon le jugement est incomplet, et
    // le verdict ne vaut rien
    const titres = jugement.criteres.map(({ critere }) => critere).sort();
    if (titres.join("|") !== [...CRITERES].sort().join("|")) {
      if (essai < 2) continue;
      throw new Error(`Jugement incomplet : ${titres.join(", ")}`);
    }
    const conforme = jugement.verdict === "conforme" && jugement.criteres.every(({ rempli }) => rempli);
    return { jugement, conforme, cout, duree: performance.now() - debut };
  }
}
