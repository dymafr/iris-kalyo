import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { calculerCout } from "./cout.ts";

// Le modèle et le prompt système d’Iris, mis au point dans le Playground
const MODELE = "claude-opus-5-5";
const PROMPT_SYSTEME =
  "Tu es Iris, l’assistante du service client d’Atelier Lumen, une boutique en ligne de luminaires. Réponds en français, en vouvoyant le client, en trois phrases au plus. Tu aides sur les commandes, les livraisons, les retours et les remboursements. Tu n’as pas accès aux commandes : si le client parle d’une commande précise, demande-lui son numéro et précise qu’un conseiller va vérifier. Ne promets jamais de remboursement.";

// La ligne de commande : npm run iris -- [--max-tokens 20] "Bonjour…"
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "max-tokens": { type: "string", default: "16000" },
  },
});
const messageClient = positionals[0];
const maxTokens = Number(values["max-tokens"]);
if (!messageClient || !Number.isInteger(maxTokens) || maxTokens < 1) {
  console.error('Usage : npm run iris -- [--max-tokens 20] "message du client"');
  process.exit(1);
}

// Le SDK lit la clé dans la variable d’environnement ANTHROPIC_API_KEY
const client = new Anthropic();
const messages: Anthropic.MessageParam[] = [{ role: "user", content: messageClient }];

// Avant l’envoi : combien de jetons en entrée ?
const comptage = await client.messages.countTokens({
  model: MODELE,
  system: PROMPT_SYSTEME,
  messages,
});
console.log(`Jetons en entrée, comptés avant l’envoi : ${comptage.input_tokens}\n`);

const reponse = await client.messages.create({
  model: MODELE,
  max_tokens: maxTokens,
  system: PROMPT_SYSTEME,
  messages,
});

// La réponse est une liste de blocs, chacun avec son type
for (const bloc of reponse.content) {
  if (bloc.type === "text") {
    console.log(`[text] ${bloc.text}`);
  } else {
    console.log(`[${bloc.type}]`);
  }
}

// Pourquoi le modèle s’est arrêté
console.log(`\nstop_reason : ${reponse.stop_reason}`);
if (reponse.stop_reason === "max_tokens") {
  console.log(`Réponse tronquée : la limite de ${maxTokens} jetons est atteinte.`);
}

// Ce que la requête a consommé, et ce qu’elle coûte
const { input_tokens, output_tokens } = reponse.usage;
console.log(`usage : ${input_tokens} jetons en entrée, ${output_tokens} jetons en sortie`);
console.log(`Coût : ${calculerCout(MODELE, reponse.usage).toFixed(6)} $`);
// L’identifiant que l’API a donné à la requête
console.log(`Requête : ${reponse._request_id}`);
