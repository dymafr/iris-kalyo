import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { enregistrerEchange, lireConversation } from "./conversations.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";

const MODELE = "claude-opus-5-5";

// Un message envoyé dans le chat d’une boutique, comme depuis son site :
//   npm run chat -- [--boutique atelier-lumen] --client lea "Bonjour…"
// Sans message, affiche la conversation enregistrée de ce client.
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    boutique: { type: "string", default: "atelier-lumen" },
    client: { type: "string" },
  },
});
const { boutique, client: idClient } = values;
const question = positionals[0];
if (!idClient) {
  console.error('Usage : npm run chat -- [--boutique atelier-lumen] --client lea ["message du client"]');
  process.exit(1);
}

// L’historique de ce client dans cette boutique, lu dans la base
const historique = lireConversation(boutique, idClient);
if (!question) {
  if (historique.length === 0) console.log("Aucune conversation enregistrée.");
  for (const message of historique) {
    console.log(`${message.role === "user" ? "Client" : "Iris"} : ${message.content}`);
  }
  process.exit(0);
}
console.log(`Historique : ${historique.length} message(s) enregistré(s)\n`);

const anthropic = new Anthropic();
const reponse = await anthropic.messages.create({
  model: MODELE,
  max_tokens: 16000,
  system: construirePromptSysteme(chargerBoutique(boutique)),
  // Tout l’historique, puis le nouveau message du client
  messages: [...historique, { role: "user", content: question }],
  // Dans un chat, le client attend : peu de réflexion suffit
  output_config: { effort: "low" },
});

const texte = reponse.content
  .filter((bloc) => bloc.type === "text")
  .map((bloc) => bloc.text)
  .join("");
console.log(`Iris : ${texte}`);

// L’échange rejoint la conversation : le prochain message le retrouvera
enregistrerEchange(boutique, idClient, question, texte);
