import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { consigneAvoir, preparerAvoir } from "./avoir.ts";
import { chargerDossier } from "./reclamations.ts";
import { executerAvecSkills, SKILL_PDF } from "./skills.ts";
import { creerClient } from "./client.ts";

// L’avoir d’un dossier en PDF, mis en page par Claude avec la Skill pdf
// d’Anthropic. Un traitement du back-office, après la décision du conseiller :
//   npm run avoir -- KS-104950 AL-SIL-01
// Les articles remboursés suivent le numéro de commande ; --motif le précise :
//   npm run avoir -- KS-104950 AL-SIL-01 --motif "Applique arrivée fêlée"
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { motif: { type: "string", default: "Remboursement accordé après réclamation" } },
});
const [commande = "KS-104950", ...refs] = positionals;
if (refs.length === 0) throw new Error("Indiquez la référence d’au moins un article remboursé : npm run avoir -- KS-104950 AL-SIL-01");

const avoir = preparerAvoir(chargerDossier(commande), refs, values.motif);
console.log(`Avoir ${avoir.numero} · ${avoir.boutique} · ${avoir.totalTTC}`);
console.log(`Skill : ${SKILL_PDF.skill_id} (${SKILL_PDF.type}), version ${SKILL_PDF.version}\n`);

const { fichiers, conteneur, cout } = await executerAvecSkills(creerClient(), {
  skills: [SKILL_PDF],
  consigne: consigneAvoir(avoir),
  dossier: `sorties/${commande}`,
});
console.log(`\nConteneur ${conteneur}`);
for (const fichier of fichiers) console.log(`${fichier.chemin} · ${(fichier.taille / 1024).toFixed(1).replace(".", ",")} Ko · ${fichier.id}`);
if (fichiers.length === 0) console.log("Aucun fichier rendu : rien n’a été copié dans $OUTPUT_DIR");
console.log(`Coût des jetons : ${cout.toFixed(3).replace(".", ",")} $`);
