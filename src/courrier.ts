import { readFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { chargerBoutique } from "./prompt.ts";
import type { Dossier } from "./reclamations.ts";

// La Skill du courrier client : un dossier du projet, que ant apply téléverse
// chez Anthropic. Son chemin est sa clé dans claude-lock.json
export const DOSSIER_SKILL = "./skills/courrier-client";

// claude-lock.json garde l’ID de la Skill et la version qu’ant apply vient de
// créer : on n’en lit que ces deux champs
const Verrou = z.object({
  resources: z.object({ [DOSSIER_SKILL]: z.object({ id: z.string(), version: z.string() }) }),
});

// La Skill personnalisée, épinglée sur la version du lockfile : une Skill
// personnalisée s’épingle par son numéro de version, comme un agent
export function lireSkill(verrou = "claude-lock.json"): Anthropic.SkillParams {
  let contenu: string;
  try {
    contenu = readFileSync(verrou, "utf8");
  } catch {
    throw new Error(`${verrou} introuvable : lancez d’abord npm run skill:appliquer`);
  }
  const lu = Verrou.safeParse(JSON.parse(contenu));
  if (!lu.success) throw new Error(`${verrou} ne connaît pas ${DOSSIER_SKILL} : lancez npm run skill:appliquer`);
  const { id, version } = lu.data.resources[DOSSIER_SKILL];
  return { type: "custom", skill_id: id, version };
}

// Le nom du courrier rendu
export const fichierCourrier = (dossier: Dossier) => `courrier-${dossier.commande}.pdf`;

// La consigne : la boutique par son identifiant (c’est le nom de son modèle
// dans la Skill), le client, puis la décision validée par le conseiller
export function consigneCourrier(dossier: Dossier, decision: string): string {
  const boutique = chargerBoutique(dossier.boutique);
  return [
    `Rédige le courrier au client de ${boutique.nom} (boutique ${dossier.boutique}) au sujet de sa commande ${dossier.commande}, en PDF.`,
    "Il annonce la décision ci-dessous, validée par le conseiller, et rien de plus.",
    `Nomme le fichier ${fichierCourrier(dossier)}, copie-le dans $OUTPUT_DIR et liste ce dossier dans la même commande.`,
    "",
    "<decision>",
    decision.trim(),
    "</decision>",
  ].join("\n");
}
