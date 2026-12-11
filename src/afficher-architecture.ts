import { creerClient } from "./client.ts";
import { COMPOSANTS, decrireCarte, verifierTout } from "./architecture.ts";

// La carte d’Iris, composant par composant :
//   npm run architecture               où tourne chaque partie, ce qu’elle appelle, son identité
//   npm run architecture -- --verifier chaque partie interrogée, sans rien dépenser ;
//                                      code de sortie 1 si une partie requise manque
console.log(`Iris : ${COMPOSANTS.length} composants\n`);
for (const ligne of decrireCarte()) console.log(ligne);

if (process.argv.includes("--verifier")) {
  console.log("\nVérification\n");
  const { lignes, code } = await verifierTout({ client: creerClient().beta, requete: fetch, racine: ".", env: process.env });
  for (const ligne of lignes) console.log(ligne);
  process.exitCode = code;
}
