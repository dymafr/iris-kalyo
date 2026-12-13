import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { MessageTexte } from "./conversations.ts";
import { chargerBoutique, remplirGabarit } from "./prompt.ts";
import { avecProfil } from "./profils.ts";
import { creerClient } from "./client.ts";
import { type Effort, maxTokensPour, REGLAGE } from "./reglages.ts";

// Trier est une tâche courte et cadrée par un schéma : un modèle rapide et peu
// cher suffit. Le modèle d’Iris, plus capable, reste celui qui répond.
// IRIS_REGLAGE=qualite, ou IRIS_MODELE_TRI et IRIS_EFFORT_TRI, les changent
// (src/reglages.ts) : Claude Haiku 5.5 en effort bas par défaut.
export const MODELE_TRI = REGLAGE.modeleTri;
export const EFFORT_TRI: Effort = REGLAGE.effortTri;

// Les intentions d’un message de client, définies une à une dans prompts/tri.md
export const INTENTIONS = [
  "suivi_livraison",
  "produit_abime",
  "retour_echange",
  "remboursement",
  "modifier_commande",
  "paiement_facture",
  "question_produit",
  "hors_perimetre",
  "autre",
] as const;

// Le contrat du tri, écrit une seule fois avec Zod : il donne à la fois le
// schéma JSON envoyé à l’API et le type TypeScript du résultat.
export const schemaTri = z.object({
  intention: z.enum(INTENTIONS),
  numeroCommande: z.string().nullable(),
  urgence: z.enum(["basse", "normale", "haute"]),
  // La question à poser au client quand sa demande est ambiguë, sinon null
  clarification: z.string().nullable(),
  resume: z.string(),
});

// Le type est déduit du schéma : { intention: "suivi_livraison" | …; numeroCommande: string | null; … }
export type Tri = z.infer<typeof schemaTri>;

const anthropic = creerClient();

// Le gabarit du prompt du tri. Le banc d’essai en mesure un autre, écrit à côté,
// avant de le mettre à sa place
export const PROMPT_TRI = "prompts/tri.md";

// Le prompt du tri pour une boutique : le gabarit rempli
export function construirePromptTri(boutique: string, fichier: string = PROMPT_TRI): string {
  const { nom, activite, horsPerimetre } = chargerBoutique(boutique);
  return remplirGabarit(readFileSync(fichier, "utf8"), {
    nom,
    activite,
    horsPerimetre: horsPerimetre.map((sujet) => `  - ${sujet}`).join("\n"),
  });
}

// Trie le message d’un client : renvoie le tri, la réponse brute de l’API et la
// durée de l’appel. Les messages précédents, s’il y en a, servent de contexte.
// Le pseudonyme du client (src/pseudonyme.ts), quand on le connaît, part dans
// metadata.user_id.
export async function trier(
  boutique: string,
  message: string,
  contexte: MessageTexte[] = [],
  modele: string = MODELE_TRI,
  utilisateur?: string,
  promptTri: string = PROMPT_TRI,
  effort: Effort = EFFORT_TRI,
): Promise<{ tri: Tri; reponse: Anthropic.Message; duree: number }> {
  const conversation = contexte
    .map((precedent) => `${precedent.role === "user" ? "Client" : "Iris"} : ${precedent.content}`)
    .join("\n");
  const contenu = contexte.length
    ? `<conversation>\n${conversation}\n</conversation>\n\n<dernier_message>\n${message}\n</dernier_message>`
    : message;

  const debut = performance.now();
  // parse envoie la requête, puis analyse et valide le JSON avec le schéma Zod.
  // Si le texte n’est pas conforme (refus, réponse tronquée), parse lève une erreur.
  const reponse = await anthropic.messages.parse({
    model: modele,
    max_tokens: maxTokensPour(effort, 4000),
    system: construirePromptTri(boutique, promptTri),
    messages: [{ role: "user", content: contenu }],
    ...(utilisateur && { metadata: { user_id: utilisateur } }),
    // Le profil utilisateur de la boutique, s’il existe (src/profils.ts)
    ...avecProfil(boutique),
    output_config: { effort, format: zodOutputFormat(schemaTri) },
  });

  // Un refus du modèle de tri n’arrête pas la réponse : la demande suit le
  // chemin par défaut, et Iris (un autre modèle) en juge
  if (reponse.stop_reason === "refusal") {
    const tri: Tri = { intention: "autre", numeroCommande: null, urgence: "normale", clarification: null, resume: message };
    return { tri, reponse, duree: performance.now() - debut };
  }
  // parsed_output est typé Tri ; il vaut null si la réponse n’a aucun bloc de texte
  if (!reponse.parsed_output) {
    throw new Error(`Tri impossible, stop_reason : ${reponse.stop_reason}`);
  }
  return { tri: reponse.parsed_output, reponse, duree: performance.now() - debut };
}
