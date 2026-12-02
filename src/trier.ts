import { parseArgs } from "node:util";
import { calculerCout } from "./cout.ts";
import { decider, decrireSuite } from "./router.ts";
import { MODELE_TRI, trier } from "./tri.ts";

// Trie le message d’un client, sans lui répondre :
//   npm run trier -- [--boutique atelier-lumen] "message du client"
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { boutique: { type: "string", default: "atelier-lumen" } },
});
const message = positionals[0];
if (!message) {
  console.error('Usage : npm run trier -- [--boutique atelier-lumen] "message du client"');
  process.exit(1);
}

const { tri, reponse, duree } = await trier(values.boutique, message);

// Ce que l’API renvoie : du texte, qui est toujours du JSON conforme au schéma
const texte = reponse.content.find((bloc) => bloc.type === "text")?.text;
console.log(`Texte reçu : ${texte}\n`);

// Une fois analysé, un objet JavaScript prêt à l’emploi
console.log(tri);
console.log(`\nIntention : ${tri.intention}`);
console.log(`Commande : ${tri.numeroCommande ?? "aucune"}`);
console.log(`Urgence : ${tri.urgence}`);
if (tri.clarification) console.log(`Question à poser au client : ${tri.clarification}`);
// La suite que le code en déduit, sans autre appel à l’API
console.log(`Suite : ${decrireSuite(decider(tri))}`);
console.log(`\nTri par ${MODELE_TRI} : ${Math.round(duree)} ms, ${calculerCout(MODELE_TRI, reponse.usage).toFixed(6)} $`);
