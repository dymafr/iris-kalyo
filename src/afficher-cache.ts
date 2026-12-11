import { parseArgs } from "node:util";
import { analyserCache, lireDiagnostics } from "./diagnostic-cache.ts";
import { MODELE } from "./repondre.ts";

// Le bilan du cache des réponses d’Iris, tiré des diagnostics enregistrés :
//   npm run bilan-cache [-- --depuis AAAA-MM-JJ]

const { values } = parseArgs({ options: { depuis: { type: "string" } } });
const lignes = lireDiagnostics(values.depuis);
const { reponses, parRaison, partLue, manques, surcout, surcoutUsage } = analyserCache(lignes, MODELE);
const pourcent = (part: number) => `${Math.round(part * 100)} %`;

console.log(`${reponses} réponse(s) ; ${pourcent(partLue)} des jetons d’entrée du premier tour lus dans le cache\n`);
console.log("Diagnostic du premier tour :");
for (const [raison, { reponses: nombre, manques: jetons }] of parRaison) {
  console.log(`  ${raison.padEnd(28)} ${String(nombre).padStart(4)} réponse(s)${jetons ? `, ${jetons} jetons manqués` : ""}`);
}
if (manques) {
  console.log(`\nJetons que le cache aurait pu fournir : ${manques}`);
  console.log(`Surcoût estimé (diagnostic : ces jetons écrits au prix d’une heure au lieu d’être lus) : ${surcout.toFixed(4)} $`);
  console.log(`Surcoût d’après usage (jetons écrits au premier tour de ces réponses) : ${surcoutUsage.toFixed(4)} $`);
}
