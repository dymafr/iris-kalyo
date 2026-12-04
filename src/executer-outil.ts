import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { executerOutil, OUTILS } from "./outils-iris.ts";
import { MODELE } from "./repondre.ts";

// Claude demande un outil, le code l’exécute contre le back-office, et prépare
// le résultat à lui renvoyer. Le back-office doit tourner : npm run kalyo-shop
//   npm run executer-outil -- --client lea "Bonjour, ma commande KS-104823 n’est toujours pas arrivée. Elle en est où ?"
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    boutique: { type: "string", default: "atelier-lumen" },
    client: { type: "string" },
  },
});
const question = positionals[0];
if (!values.client || !question) {
  console.error('Usage : npm run executer-outil -- [--boutique atelier-lumen] --client lea "message du client"');
  process.exit(1);
}
// La session : la boutique du chat et le client connecté
const session = { boutique: values.boutique, client: values.client };

const anthropic = new Anthropic();
const message = await anthropic.messages.create({
  model: MODELE,
  max_tokens: 16000,
  tools: OUTILS,
  messages: [{ role: "user", content: question }],
});
console.log(`stop_reason : ${message.stop_reason}\n`);

for (const bloc of message.content) {
  if (bloc.type !== "tool_use") continue;
  console.log(`Claude demande ${bloc.name}, avec ${JSON.stringify(bloc.input)} (id ${bloc.id})\n`);
  const resultat = await executerOutil(bloc, session);
  console.log(`Le bloc tool_result à lui renvoyer, pour l’id ${resultat.tool_use_id} : son contenu, indenté pour l’écran`);
  console.log(JSON.stringify(JSON.parse(resultat.content as string), null, 2));
}
