import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { calculerCout } from "./cout.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { creerClient } from "./client.ts";

const MODELE = "claude-opus-5-5";
// Les niveaux d’effort proposés pour Iris. Le modèle accepte aussi xhigh et max,
// à réserver aux tâches où l’on a mesuré un gain de qualité.
const EFFORTS = ["low", "medium", "high"] as const;

// La ligne de commande :
// npm run iris -- [--boutique bivouac-boreal] [--effort low] [--max-tokens 20] "Bonjour…"
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    boutique: { type: "string", default: "atelier-lumen" },
    // medium est aussi l’effort par défaut de l’API pour ce modèle
    effort: { type: "string", default: "medium" },
    "max-tokens": { type: "string", default: "16000" },
  },
});
const messageClient = positionals[0];
const effort = EFFORTS.find((niveau) => niveau === values.effort);
const maxTokens = Number(values["max-tokens"]);
if (!messageClient || !effort || !Number.isInteger(maxTokens) || maxTokens < 1) {
  console.error(
    'Usage : npm run iris -- [--boutique atelier-lumen] [--effort low|medium|high] [--max-tokens 20] "message du client"',
  );
  process.exit(1);
}

// Le prompt système : les consignes permanentes d’Iris pour cette boutique, les
// mêmes pour tous ses clients. Le message du client et ses données vont dans
// messages.
const PROMPT_SYSTEME = construirePromptSysteme(chargerBoutique(values.boutique));

// Le SDK lit la clé dans la variable d’environnement ANTHROPIC_API_KEY
const client = creerClient();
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
  // Sur ce modèle, la réflexion est toujours active : l’effort règle sa profondeur.
  // display: "summarized" en renvoie un résumé ; sans lui, le texte reste vide.
  thinking: { type: "adaptive", display: "summarized" },
  output_config: { effort },
});

// La réponse est une liste de blocs, chacun avec son type
for (const bloc of reponse.content) {
  if (bloc.type === "thinking") {
    console.log(`[thinking] ${bloc.thinking}\n`);
  } else if (bloc.type === "text") {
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
const { input_tokens, output_tokens, output_tokens_details } = reponse.usage;
console.log(`usage : ${input_tokens} jetons en entrée, ${output_tokens} jetons en sortie`);
if (output_tokens_details) {
  console.log(`dont réflexion : ${output_tokens_details.thinking_tokens} jetons`);
}
console.log(`Coût : ${calculerCout(MODELE, reponse.usage).toFixed(6)} $`);
// L’identifiant que l’API a donné à la requête
console.log(`Requête : ${reponse._request_id}`);
