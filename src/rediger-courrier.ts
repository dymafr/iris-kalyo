import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { consigneCourrier, lireSkill } from "./courrier.ts";
import { chargerDossier } from "./reclamations.ts";
import { executerAvecSkills, SKILL_PDF } from "./skills.ts";
import { DECISION } from "./sorties.ts";

// Le courrier d’un dossier en PDF, au format de sa boutique, une fois la
// décision validée par le conseiller : la Skill courrier-client donne le
// modèle de la boutique, la Skill pdf la mise en page.
//   npm run courrier -- KS-104950
// La décision est celle qu’Iris Réclamations a écrite (npm run instruire)
const dossier = chargerDossier(process.argv[2] ?? "KS-104950");
const rangerDans = `sorties/${dossier.commande}`;
const decision = readFileSync(`${rangerDans}/${DECISION}`, "utf8");

const courrier = lireSkill();
console.log(`Skills : courrier-client (${courrier.skill_id}, version ${courrier.version}) · pdf (version ${SKILL_PDF.version})\n`);

const { fichiers, cout } = await executerAvecSkills(new Anthropic(), {
  skills: [courrier, SKILL_PDF],
  consigne: consigneCourrier(dossier, decision),
  dossier: rangerDans,
});
console.log("");
for (const fichier of fichiers) console.log(`${fichier.chemin} · ${(fichier.taille / 1024).toFixed(1).replace(".", ",")} Ko`);
if (fichiers.length === 0) console.log("Aucun fichier rendu : rien n’a été copié dans $OUTPUT_DIR");
console.log(`Coût des jetons : ${cout.toFixed(3).replace(".", ",")} $`);
