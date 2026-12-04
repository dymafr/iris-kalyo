import { parseArgs } from "node:util";
import { boucleAgent } from "./agent.ts";
import { calculerCout } from "./cout.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { MODELE } from "./repondre.ts";

// La boucle d’Iris, tour par tour : ce que Claude répond, les outils qu’il
// demande et les résultats qu’il reçoit. Ni documents ni historique : seulement
// le prompt système et la question. Le back-office doit tourner : npm run kalyo-shop
//   npm run boucle -- --client lea "Bonjour, ma commande KS-104823 n’est toujours pas arrivée. Elle en est où ?"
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
  console.error('Usage : npm run boucle -- [--boutique atelier-lumen] --client lea "message du client"');
  process.exit(1);
}
console.log(`Client ${client}, ${boutique} : « ${question} »`);

const { tours, messages } = await boucleAgent(
  {
    model: MODELE,
    max_tokens: 16000,
    system: construirePromptSysteme(chargerBoutique(boutique)),
    messages: [{ role: "user", content: question }],
    output_config: { effort: "low" },
  },
  { boutique, client },
);

// La conversation à la fin de la boucle : la question, puis, à chaque tour, la
// réponse de Claude et, s’il a demandé des outils, le message de leurs résultats
const abreger = (texte: string) => (texte.length > 110 ? `${texte.slice(0, 110)}… (${texte.length} caractères)` : texte);
for (const [i, tour] of tours.entries()) {
  const { input_tokens, output_tokens } = tour.usage;
  console.log(`\nTour ${i + 1} : stop_reason « ${tour.stop_reason} », ${input_tokens} jetons en entrée, ${output_tokens} en sortie`);
  for (const bloc of tour.content) {
    if (bloc.type === "thinking") {
      console.log(`  thinking  ${bloc.thinking.length} caractères affichés, signature de ${bloc.signature.length} caractères`);
    }
    if (bloc.type === "text") console.log(`  text      ${bloc.text}`);
    if (bloc.type === "tool_use") console.log(`  tool_use  ${bloc.name} ${JSON.stringify(bloc.input)}, id ${bloc.id}`);
  }

  // Les résultats suivent la réponse qui les a demandés
  const resultats = messages[2 * i + 2];
  if (!resultats || typeof resultats.content === "string") continue;
  console.log(`Le code exécute ${resultats.content.length} outil(s) et répond, côté user :`);
  for (const bloc of resultats.content) {
    if (bloc.type === "tool_result" && typeof bloc.content === "string") {
      console.log(`  tool_result  pour ${bloc.tool_use_id} : ${abreger(bloc.content)}`);
    }
  }
}

const cout = tours.reduce((total, tour) => total + calculerCout(MODELE, tour.usage), 0);
console.log(`\n${tours.length} tour(s), ${messages.length} messages dans la conversation, ${cout.toFixed(6)} $`);
