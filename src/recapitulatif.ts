import Anthropic from "@anthropic-ai/sdk";
import { lireIdentifiantsNuit } from "./file-de-nuit.ts";
import { decrireVerdicts, enregistrer, preparerRecapitulatif } from "./recapitulatif-du-matin.ts";
import { demarrerTraces } from "./traces.ts";

// Le récapitulatif du matin d’une journée déposée, boutique par boutique :
//   npm run recapitulatif -- 2026-12-08
// Il s’affiche dans l’écran Réclamations du back-office, et un message par
// boutique est déposé dans donnees/envois/ : rien n’est envoyé.
const journee = process.argv[2] ?? "";
if (!/^\d{4}-\d{2}-\d{2}$/.test(journee)) throw new Error("npm run recapitulatif attend une journée, comme 2026-12-08");

// Un texte plié à 120 colonnes, mot par mot ; la suite d’une ligne s’aligne
// sous son début
function plier(texte: string, retrait = ""): string {
  const lignes: string[] = [];
  let ligne = retrait;
  for (const mot of texte.split(" ")) {
    const debut = ligne.trim() === retrait.trim();
    if (!debut && ligne.length + 1 + mot.length > 120) {
      lignes.push(ligne);
      ligne = " ".repeat(retrait.length) + mot;
    } else {
      ligne = debut ? `${ligne}${mot}` : `${ligne} ${mot}`;
    }
  }
  return [...lignes, ligne].join("\n");
}

const traces = demarrerTraces("iris-recapitulatif");
const anthropic = new Anthropic();
const { file } = lireIdentifiantsNuit();

const recapitulatifs = await preparerRecapitulatif(anthropic, file, journee);
for (const { nom, dossiers, verdicts, nonCouverts, ecart, resume, tendances, verifie, ecarte } of recapitulatifs) {
  const veille = !ecart ? "" : ecart.dossiers === 0 ? ", autant que la veille" : `, ${ecart.dossiers > 0 ? "+" : ""}${ecart.dossiers} sur la veille`;
  console.log(`\n${nom} : ${dossiers} dossier${dossiers > 1 ? "s" : ""}${veille} · ${decrireVerdicts(verdicts)}${nonCouverts.length ? ` · ${nonCouverts.length} sans décision` : ""}`);
  console.log(plier(resume));
  for (const tendance of tendances) console.log(plier(tendance, "  - "));
  if (!verifie) console.log(`  (texte écarté, il citait : ${ecarte.join(", ")})`);
}
const { fichier, envois } = enregistrer(recapitulatifs, journee);
console.log(fichier ? `\nBack-office : ${fichier}` : `Aucun dossier déposé le ${journee} dans la file : rien à récapituler.`);
for (const envoi of envois) console.log(`Message déposé : ${envoi}`);
await traces.arreter();
