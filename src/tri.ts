import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { chargerBoutique, remplirGabarit } from "./prompt.ts";

export const MODELE_TRI = "claude-opus-5-5";

// Ce que le tri d’un message doit rendre, pour que le code décide de la suite
export interface Tri {
  intention: string;
  numeroCommande: string | null;
  urgence: "basse" | "normale" | "haute";
  resume: string;
}

// Le même contrat en JSON Schema. Avec ce schéma, l’API contraint la réponse :
// un objet, ces quatre champs et aucun autre, chacun du bon type.
const SCHEMA_TRI = {
  type: "object",
  properties: {
    intention: { type: "string" },
    numeroCommande: { type: ["string", "null"] },
    urgence: { type: "string", enum: ["basse", "normale", "haute"] },
    resume: { type: "string" },
  },
  required: ["intention", "numeroCommande", "urgence", "resume"],
  additionalProperties: false,
};

const anthropic = new Anthropic();

// Trie le message d’un client : renvoie le tri, et la réponse brute de l’API
export async function trier(
  boutique: string,
  message: string,
): Promise<{ tri: Tri; reponse: Anthropic.Message }> {
  const { nom, activite } = chargerBoutique(boutique);
  const reponse = await anthropic.messages.create({
    model: MODELE_TRI,
    max_tokens: 4000,
    system: remplirGabarit(readFileSync("prompts/tri.md", "utf8"), { nom, activite }),
    messages: [{ role: "user", content: message }],
    output_config: {
      effort: "low",
      // La sortie structurée : la réponse respectera ce schéma JSON
      format: { type: "json_schema", schema: SCHEMA_TRI },
    },
  });

  // Le JSON arrive comme du texte, dans le bloc text qui suit la réflexion.
  // Un refus ou une réponse tronquée (max_tokens) peut ne pas respecter le schéma.
  const bloc = reponse.content.find((b) => b.type === "text");
  if (reponse.stop_reason !== "end_turn" || !bloc) {
    throw new Error(`Tri impossible, stop_reason : ${reponse.stop_reason}`);
  }
  return { tri: JSON.parse(bloc.text) as Tri, reponse };
}
