import { parseArgs } from "node:util";
import type Anthropic from "@anthropic-ai/sdk";
import { boucleAgent } from "./agent.ts";
import { boucleALaMain } from "./boucle-a-la-main.ts";
import { calculerCout } from "./cout.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { MODELE } from "./repondre.ts";

// La même question, deux boucles : celle du chapitre 7, écrite à la main, puis
// le Tool Runner du SDK. Ni documents ni historique : le prompt système et la
// question. Le back-office doit tourner : npm run kalyo-shop
//   npm run comparer-boucles -- --client lea "Bonjour, où en est ma suspension Halo ? Et je pourrai la renvoyer si elle ne va pas dans mon salon ?"
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    boutique: { type: "string", default: "atelier-lumen" },
    client: { type: "string" },
  },
});
const { boutique, client } = values;
const question = positionals[0];
if (!client || !question) {
  console.error('Usage : npm run comparer-boucles -- [--boutique atelier-lumen] --client lea "message du client"');
  process.exit(1);
}
console.log(`Client ${client}, ${boutique} : « ${question} »`);

const requete = {
  model: MODELE,
  max_tokens: 16000,
  system: construirePromptSysteme(chargerBoutique(boutique)),
  messages: [{ role: "user" as const, content: question }],
  output_config: { effort: "low" as const },
};
const session = { boutique, client };

// Ce qui suit la question : les appels de Claude, les résultats renvoyés, sa
// réponse. Les deux boucles rendent la conversation sous la même forme.
type Conversation = (Anthropic.MessageParam | Anthropic.Beta.BetaMessageParam)[];
function afficher(messages: Conversation, tours: { usage: Anthropic.Usage | Anthropic.Beta.BetaUsage }[], duree: number) {
  for (const { content } of messages.slice(1)) {
    if (!Array.isArray(content)) continue;
    for (const bloc of content) {
      if (bloc.type === "tool_use") console.log(`  tool_use     ${bloc.name} ${JSON.stringify(bloc.input)}`);
      if (bloc.type === "tool_result") {
        const texte = String(bloc.content);
        console.log(`  tool_result  ${bloc.is_error ? "is_error: true, " : ""}${texte.slice(0, 90)}… (${texte.length} caractères)`);
      }
      if (bloc.type === "text") console.log(`  text         ${bloc.text}`);
    }
  }
  const cout = tours.reduce((total, tour) => total + calculerCout(MODELE, tour.usage), 0);
  console.log(`  ${tours.length} tour(s), ${messages.length} messages, ${Math.round(duree)} ms, ${cout.toFixed(6)} $`);
}

console.log("\n1. La boucle écrite à la main (src/boucle-a-la-main.ts)");
let debut = performance.now();
const aLaMain = await boucleALaMain(requete, session);
afficher(aLaMain.messages, aLaMain.tours, performance.now() - debut);

console.log("\n2. Le Tool Runner du SDK (src/agent.ts)");
debut = performance.now();
const runner = await boucleAgent(requete, session);
afficher(runner.messages, runner.tours, performance.now() - debut);
