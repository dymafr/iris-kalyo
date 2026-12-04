import Anthropic from "@anthropic-ai/sdk";
import { calculerCout } from "./cout.ts";
import { demarrerFausseApi } from "./fausse-api.ts";
import { MODELE } from "./repondre.ts";

// Un repli, simulé par la fausse API : la vraie API ne refuse pas sur commande.
// Claude Opus 5.5 commence à répondre, puis refuse ; le modèle de repli reprend
// dans le même flux. Les blocs, les événements et l’usage ont la forme que
// décrit la documentation ; les jetons sont inventés.
//   npm run repli
const REPLI = "claude-opus-4-8";
const api = await demarrerFausseApi([
  {
    message: {
      content: [
        { type: "text", text: "Votre commande KS-104823 " },
        { type: "fallback", from: { model: MODELE }, to: { model: REPLI }, trigger: { type: "refusal", category: "general_harms" } },
        { type: "text", text: "est en route : le transporteur prévoit de la livrer lundi." },
      ],
      stop_reason: "end_turn",
      usage: {
        input_tokens: 2900,
        output_tokens: 24,
        // Chaque tentative, au prix de son modèle : la première a refusé en cours de réponse
        iterations: [
          { type: "message", model: MODELE, input_tokens: 2900, output_tokens: 9, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
          { type: "fallback_message", model: REPLI, input_tokens: 2900, output_tokens: 24, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        ],
      },
    },
  },
]);

// La liste nommée, comme dans l’exemple de la documentation : avec « default »,
// le modèle de repli dépend de la catégorie du refus, et n’est pas publié
const client = new Anthropic({ baseURL: api.url, apiKey: "cle-factice" });
const flux = client.beta.messages.stream({
  model: MODELE,
  max_tokens: 16000,
  messages: [{ role: "user", content: "Bonjour, où en est ma commande KS-104823 ?" }],
  betas: ["server-side-fallback-2026-07-01"],
  fallbacks: [{ model: REPLI }],
});

// Les événements du flux, dans l’ordre
flux.on("streamEvent", (evenement) => {
  if (evenement.type === "message_start") console.log(`  message_start        model ${evenement.message.model}`);
  if (evenement.type === "content_block_start" && evenement.content_block.type === "fallback") {
    const { from, to, trigger } = evenement.content_block;
    console.log(`  content_block_start  fallback : ${from.model} → ${to.model} (${JSON.stringify(trigger)})`);
  }
  if (evenement.type === "content_block_delta" && evenement.delta.type === "text_delta") {
    console.log(`  text_delta           ${JSON.stringify(evenement.delta.text)}`);
  }
  if (evenement.type === "message_delta") console.log(`  message_delta        stop_reason ${evenement.delta.stop_reason}`);
});
const message = await flux.finalMessage();
await api.fermer();

console.log(`\nLe message final : model ${message.model}, stop_reason ${message.stop_reason}`);
console.log(`  content : ${message.content.map((bloc) => bloc.type).join(", ")}`);
for (const tentative of message.usage.iterations ?? []) {
  if (!("model" in tentative) || !tentative.model) continue;
  const cout = calculerCout(tentative.model, tentative);
  console.log(
    `  usage.iterations : ${tentative.type.padEnd(16)} ${tentative.model.padEnd(16)} ${tentative.input_tokens} en entrée, ${tentative.output_tokens} en sortie, ${cout.toFixed(6)} $`,
  );
}
console.log(`  coût de la réponse : ${calculerCout(MODELE, message.usage).toFixed(6)} $ (la somme des tentatives : l’usage de tête ne compte que la dernière)`);
