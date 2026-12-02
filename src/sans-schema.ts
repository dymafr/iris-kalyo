import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { chargerBoutique, remplirGabarit } from "./prompt.ts";
import { MODELE_TRI } from "./tri.ts";

// Le même tri, mais le JSON est seulement demandé dans le prompt, sans schéma :
//   npm run sans-schema -- "message du client"
const message = process.argv[2];
if (!message) {
  console.error('Usage : npm run sans-schema -- "message du client"');
  process.exit(1);
}

const { nom, activite } = chargerBoutique("atelier-lumen");
const anthropic = new Anthropic();
const reponse = await anthropic.messages.create({
  model: MODELE_TRI,
  max_tokens: 4000,
  system:
    remplirGabarit(readFileSync("prompts/tri.md", "utf8"), { nom, activite }) +
    "\nRéponds par un objet JSON avec ces quatre champs.",
  messages: [{ role: "user", content: message }],
  output_config: { effort: "low" },
});

const texte = reponse.content
  .filter((bloc) => bloc.type === "text")
  .map((bloc) => bloc.text)
  .join("");
console.log(`Texte reçu :\n${texte}\n`);

// Rien ne garantit que ce texte soit du JSON, ni qu’il ait les bons champs
try {
  console.log("JSON.parse réussit :", JSON.parse(texte));
} catch (erreur) {
  console.log(`JSON.parse échoue : ${(erreur as Error).message}`);
}
