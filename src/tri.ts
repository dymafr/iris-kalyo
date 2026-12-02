import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { chargerBoutique, remplirGabarit } from "./prompt.ts";

export const MODELE_TRI = "claude-opus-5-5";

// Le contrat du tri, écrit une seule fois avec Zod : il donne à la fois le
// schéma JSON envoyé à l’API et le type TypeScript du résultat.
export const schemaTri = z.object({
  intention: z.string(),
  numeroCommande: z.string().nullable(),
  urgence: z.enum(["basse", "normale", "haute"]),
  resume: z.string(),
});

// Le type est déduit du schéma : { intention: string; numeroCommande: string | null; … }
export type Tri = z.infer<typeof schemaTri>;

const anthropic = new Anthropic();

// Trie le message d’un client : renvoie le tri, et la réponse brute de l’API
export async function trier(
  boutique: string,
  message: string,
): Promise<{ tri: Tri; reponse: Anthropic.Message }> {
  const { nom, activite } = chargerBoutique(boutique);
  // parse envoie la requête, puis analyse et valide le JSON avec le schéma Zod.
  // Si le texte n’est pas conforme (refus, réponse tronquée), parse lève une erreur.
  const reponse = await anthropic.messages.parse({
    model: MODELE_TRI,
    max_tokens: 4000,
    system: remplirGabarit(readFileSync("prompts/tri.md", "utf8"), { nom, activite }),
    messages: [{ role: "user", content: message }],
    output_config: { effort: "low", format: zodOutputFormat(schemaTri) },
  });

  // parsed_output est typé Tri ; il vaut null si la réponse n’a aucun bloc de texte
  if (!reponse.parsed_output) {
    throw new Error(`Tri impossible, stop_reason : ${reponse.stop_reason}`);
  }
  return { tri: reponse.parsed_output, reponse };
}
