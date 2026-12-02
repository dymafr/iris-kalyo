import Anthropic from "@anthropic-ai/sdk";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { MODELE } from "./repondre.ts";

// Les événements d’une réponse en streaming, un par ligne, avec leur instant :
//   npm run evenements -- "Bonjour, vous livrez en Belgique ?"
const question = process.argv[2];
if (!question) {
  console.error('Usage : npm run evenements -- "message du client"');
  process.exit(1);
}

const anthropic = new Anthropic();
const stream = anthropic.messages.stream({
  model: MODELE,
  max_tokens: 16000,
  system: construirePromptSysteme(chargerBoutique("atelier-lumen")),
  messages: [{ role: "user", content: question }],
  output_config: { effort: "low" },
});

const debut = performance.now();
const afficher = (type: string, detail = "") =>
  console.log(`${String(Math.round(performance.now() - debut)).padStart(6)} ms  ${type.padEnd(20)}${detail}`);

// Le flux se parcourt comme une liste dont les éléments arrivent un à un
for await (const evenement of stream) {
  switch (evenement.type) {
    case "message_start":
      afficher(evenement.type, `${evenement.message.id}, ${evenement.message.usage.input_tokens} jetons en entrée`);
      break;
    case "content_block_start":
      afficher(evenement.type, `bloc ${evenement.index} : ${evenement.content_block.type}`);
      break;
    case "content_block_delta":
      // text_delta porte un morceau du texte ; la réflexion, elle, n’envoie que sa signature
      afficher(
        evenement.type,
        evenement.delta.type === "text_delta"
          ? `text_delta ${JSON.stringify(evenement.delta.text)}`
          : evenement.delta.type,
      );
      break;
    case "content_block_stop":
      afficher(evenement.type, `bloc ${evenement.index}`);
      break;
    case "message_delta":
      afficher(
        evenement.type,
        `stop_reason : ${evenement.delta.stop_reason}, ${evenement.usage.output_tokens} jetons en sortie`,
      );
      break;
    case "message_stop":
      afficher(evenement.type);
      break;
  }
}
