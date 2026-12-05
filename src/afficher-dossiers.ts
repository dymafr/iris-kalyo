import { statSync } from "node:fs";
import { chargerBoutique } from "./prompt.ts";
import { chargerDossier, listerDossiers } from "./reclamations.ts";

// Les dossiers de réclamation en attente, et ce qu’il faut examiner pour
// instruire chacun :
//   npm run dossiers
const ko = (chemin: string) => `${Math.round(statSync(chemin).size / 1024)} Ko`;
const numeros = listerDossiers();

console.log(`${numeros.length} dossiers de réclamation à instruire.`);
console.log("Pour chacun : lire la facture, examiner les photos, retrouver l’article des CGV,");
console.log("compter les jours depuis la livraison, puis proposer une décision au conseiller.\n");

for (const numero of numeros) {
  const dossier = chargerDossier(numero);
  const deposeLe = new Date(dossier.deposeLe).toLocaleString("fr-FR", {
    timeZone: "Europe/Paris",
    dateStyle: "short",
    timeStyle: "short",
  });
  const cgv = `boutiques/${dossier.boutique}/cgv.md`;
  console.log(`${numero} · ${chargerBoutique(dossier.boutique).nom} · client ${dossier.client} · déposé le ${deposeLe}`);
  console.log(`  « ${dossier.message} »`);
  for (const piece of [...dossier.pieces, cgv]) console.log(`  + ${piece} (${ko(piece)})`);
  console.log();
}
