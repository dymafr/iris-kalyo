import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { calculerCout } from "./cout.ts";
import { MODELE, texteDe } from "./repondre.ts";

// Une question sur un PDF, sans rien d’autre autour :
//   npm run lire-pdf -- conversations/factures/KS-104950.pdf "Quand cette commande a-t-elle été livrée ?"
const [chemin, question] = process.argv.slice(2);
if (!chemin || !question) {
  console.error('Usage : npm run lire-pdf -- <fichier.pdf> "question"');
  process.exit(1);
}

// Le fichier part dans la requête, encodé en base64 : un tiers plus lourd
const pdf = readFileSync(chemin);
const donnees = pdf.toString("base64");
console.log(`${chemin} : ${Math.round(pdf.length / 1024)} Ko, ${Math.round(donnees.length / 1024)} Ko en base64\n`);

const anthropic = new Anthropic();
const message = await anthropic.messages.create({
  model: MODELE,
  max_tokens: 2000,
  messages: [
    {
      role: "user",
      content: [
        // Le document d’abord, la question ensuite
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: donnees } },
        { type: "text", text: question },
      ],
    },
  ],
  output_config: { effort: "low" },
});

console.log(texteDe(message));
console.log(`\nJetons en entrée : ${message.usage.input_tokens}, en sortie : ${message.usage.output_tokens}`);
console.log(`Coût : ${calculerCout(MODELE, message.usage).toFixed(6)} $`);
