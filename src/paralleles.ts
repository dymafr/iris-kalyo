import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { executerOutil, OUTILS } from "./outils-iris.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { MODELE } from "./repondre.ts";
import { creerClient } from "./client.ts";

// Plusieurs outils demandés dans une même réponse : exécutés l’un après l’autre,
// puis en même temps, et leurs résultats réunis dans un seul message.
// Le back-office, avec une latence pour mesurer l’écart :
//   KALYO_SHOP_LATENCE=800 npm run kalyo-shop
//   npm run paralleles -- --client lea "Ma suspension Halo, commande KS-104823 : elle arrive quand ? Et je pourrai la renvoyer si elle ne me plaît pas ?"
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
  console.error('Usage : npm run paralleles -- [--boutique atelier-lumen] --client lea "message du client"');
  process.exit(1);
}
const session = { boutique, client };

const anthropic = creerClient();
const message = await anthropic.messages.create({
  model: MODELE,
  max_tokens: 16000,
  system: construirePromptSysteme(chargerBoutique(boutique)),
  tools: OUTILS,
  messages: [{ role: "user", content: question }],
  output_config: { effort: "low" },
});
const appels = message.content.filter((bloc) => bloc.type === "tool_use");
console.log(`stop_reason : ${message.stop_reason}, ${appels.length} appel(s) d’outil dans la même réponse :`);
for (const appel of appels) console.log(`  ${appel.name} ${JSON.stringify(appel.input)}, id ${appel.id}`);

// L’un après l’autre…
let debut = performance.now();
for (const appel of appels) await executerOutil(appel, session);
console.log(`\nExécutés l’un après l’autre : ${Math.round(performance.now() - debut)} ms`);

// … ou en même temps : l’ordre ne compte pas, chaque résultat porte l’id de son appel
debut = performance.now();
const resultats = await Promise.all(appels.map((appel) => executerOutil(appel, session)));
console.log(`Exécutés en même temps : ${Math.round(performance.now() - debut)} ms`);

// Tous les résultats repartent ensemble, dans un seul message du côté user
const suite: Anthropic.MessageParam = { role: "user", content: resultats };
const abreger = (cle: string, valeur: unknown) =>
  cle === "content" && typeof valeur === "string" ? `${valeur.slice(0, 60)}… (${valeur.length} caractères)` : valeur;
console.log("\nLe message qui suit la réponse de Claude :");
console.log(JSON.stringify(suite, abreger, 2));
