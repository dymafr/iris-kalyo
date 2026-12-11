import Anthropic from "@anthropic-ai/sdk";
import type { Compaction, MessageTexte } from "./conversations.ts";
import { calculerCout } from "./cout.ts";
import { creerClient } from "./client.ts";
import { fileDesReponses, observerLimites } from "./file-attente.ts";

// Au-delà de ce nombre de jetons en entrée, les anciens échanges sont compactés.
// Volontairement bas pour la démonstration : en production, plutôt 20 000 ou plus.
// 2 300 au chapitre 4 ; le prompt système, qui a grossi depuis (outils,
// protections), et une première question en comptent désormais près de 2 800.
export const LIMITE_JETONS = 4000;
// Les derniers messages restent toujours entiers : les deux derniers échanges
const MESSAGES_GARDES = 4;
// La compaction à la demande, en bêta : l’en-tête accompagne la requête qui
// compacte, et chaque requête qui renvoie ensuite le bloc
export const BETA_COMPACTION = "compact-2026-09-04";

// Ce que le résumé doit garder, à la place du prompt de résumé de l’API. Le
// résumé n’appelle aucun outil : il doit le savoir.
const CONSIGNES =
  "Résume cette conversation entre un client et Iris, l’assistante du service client d’une boutique en ligne. " +
  "Ton résumé remplacera ces messages dans la suite de la conversation : garde tout ce qui peut encore servir " +
  "(prénom, numéros de commande, produits, adresses, dates, problèmes signalés, ce qu’Iris a répondu ou annoncé, " +
  "ce qui reste en suspens). Écris en français, en texte brut, en 120 mots au plus. " +
  "N’appelle aucun outil : réponds par le résumé seul.";

// Le comptage et le résumé font partie de la réponse : la file d’attente du
// chat (src/file-attente.ts) voit aussi leurs 429
const anthropic = creerClient({ fetch: observerLimites(fileDesReponses) });

// Ce que l’on sait de la conversation avant d’envoyer une nouvelle question
export interface Contexte {
  modele: string; // le modèle qui recevra la requête, et qui compacte
  systeme: string;
  outils?: Anthropic.Beta.BetaToolUnion[]; // les outils de la conversation, que la requête qui compacte envoie aussi
  historique: MessageTexte[]; // tous les messages enregistrés
  compaction?: Compaction; // la compaction déjà faite, s’il y en a une
  utilisateur?: string; // le pseudonyme du client (src/pseudonyme.ts), pour metadata.user_id
  profil?: string; // le profil utilisateur de la boutique (src/profils.ts), s’il existe
}

export interface Preparation {
  bloc?: Anthropic.Beta.BetaCompactionBlockParam; // le résumé signé, qui passe en tête
  messages: Anthropic.MessageParam[]; // la conversation qui le suit, et la question
  jetons: number; // les jetons en entrée de cette requête, comptés avant l’envoi
  nouvelleCompaction?: Compaction; // à enregistrer, si les anciens messages viennent d’être compactés
  coutCompaction: number; // ce qu’a coûté cette compaction, en dollars
}

// Le bloc de compaction passe en tête des messages, dans un message de
// l’assistant à lui seul ; la conversation qui le suit commence par le client
export function avecCompaction(
  bloc: Anthropic.Beta.BetaCompactionBlockParam | undefined,
  messages: Anthropic.Beta.BetaMessageParam[],
): Anthropic.Beta.BetaMessageParam[] {
  return bloc ? [{ role: "assistant", content: [bloc] }, ...messages] : messages;
}

// Compacte des messages, avec le bloc précédent s’il existe : le nouveau bloc
// résume l’ancien résumé et tout ce qui le suit. La requête porte le même prompt
// système et les mêmes outils que la conversation (le résumé les lit, sans
// appeler d’outil), et le paramètre compaction : l’API résume, sans répondre, et
// rend le bloc seul.
async function compacter(
  { modele, systeme, outils, utilisateur, profil }: Contexte,
  bloc: Anthropic.Beta.BetaCompactionBlockParam | undefined,
  messages: MessageTexte[],
) {
  const reponse = await anthropic.beta.messages.create({
    model: modele,
    max_tokens: 4000, // le résumé et la réflexion qui le précède
    system: systeme,
    tools: outils,
    messages: avecCompaction(bloc, messages),
    compaction: { type: "summarize", instructions: CONSIGNES },
    // La conversation résumée est celle d’un client : son pseudonyme suit
    ...(utilisateur && { metadata: { user_id: utilisateur } }),
    ...(profil && { user_profile_id: profil }),
    output_config: { effort: "low" },
    betas: [BETA_COMPACTION],
  });
  // L’usage de la réponse est à zéro : le résumé est compté dans usage.iterations
  const cout = calculerCout(modele, reponse.usage);
  // Pas de résumé (stop_reason autre que « compaction ») : la conversation
  // continue telle quelle, et une compaction sera retentée au prochain message
  const nouveau = reponse.content.find((b) => b.type === "compaction");
  if (reponse.stop_reason !== "compaction" || !nouveau) return { cout };
  return { bloc: nouveau as Anthropic.Beta.BetaCompactionBlockParam, cout };
}

// Prépare les messages d’une nouvelle question : la conversation telle quelle si
// elle tient sous la limite ; sinon, les plus anciens messages sont compactés
// par l’API, et seuls les derniers restent entiers, après le bloc. La limite
// porte sur le prompt système et la conversation : les outils n’y comptent pas.
export async function preparerMessages(contexte: Contexte, question: string): Promise<Preparation> {
  const { modele, systeme, historique, compaction, profil } = contexte;
  const compter = async (bloc: Anthropic.Beta.BetaCompactionBlockParam | undefined, messages: MessageTexte[]) =>
    (
      await anthropic.beta.messages.countTokens({
        model: modele,
        system: systeme,
        messages: avecCompaction(bloc, messages),
        ...(profil && { user_profile_id: profil }),
        betas: [BETA_COMPACTION],
      })
    ).input_tokens;

  // Les messages que le bloc ne couvre pas encore, puis la question
  const recents = historique.slice(compaction?.messages ?? 0);
  const nouveau: MessageTexte = { role: "user", content: question };
  const jetons = await compter(compaction?.bloc, [...recents, nouveau]);
  if (jetons <= LIMITE_JETONS || recents.length <= MESSAGES_GARDES) {
    return { bloc: compaction?.bloc, messages: [...recents, nouveau], jetons, coutCompaction: 0 };
  }

  // Trop long : tout ce qui précède les derniers messages est compacté
  const anciens = recents.slice(0, -MESSAGES_GARDES);
  const { bloc, cout } = await compacter(contexte, compaction?.bloc, anciens);
  if (!bloc) return { bloc: compaction?.bloc, messages: [...recents, nouveau], jetons, coutCompaction: cout };
  const nouvelleCompaction = { bloc, messages: (compaction?.messages ?? 0) + anciens.length };
  const gardes = [...recents.slice(-MESSAGES_GARDES), nouveau];
  return {
    bloc,
    messages: gardes,
    jetons: await compter(bloc, gardes),
    nouvelleCompaction,
    coutCompaction: cout,
  };
}
