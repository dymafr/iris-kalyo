import { readFileSync } from "node:fs";
import type { BetaManagedAgentsUserDefineOutcomeEventParams } from "@anthropic-ai/sdk/resources/beta/sessions/events";
import { chargerBoutique } from "./prompt.ts";
import type { Dossier } from "./reclamations.ts";

// L’objectif d’une instruction (un outcome, en bêta) : ce que la session doit
// rendre, et la grille qui dit si c’est fait. Un correcteur, dans un contexte
// séparé de celui de l’agent, juge les sorties contre la grille ; tant qu’un
// critère manque, l’agent reprend son travail, jusqu’à ITERATIONS_MAX
// évaluations.

// La grille de chaque boutique, tirée de ses CGV : boutiques/<slug>/grille.md
export function lireGrille(boutique: string): string {
  return readFileSync(`boutiques/${boutique}/grille.md`, "utf8").replace(/\r\n/g, "\n");
}

// Trois évaluations au plus : la valeur par défaut de l’API, écrite pour
// qu’elle se lise (20 au plus)
export const ITERATIONS_MAX = 3;

export function objectifDuDossier(dossier: Dossier): BetaManagedAgentsUserDefineOutcomeEventParams {
  const { nom } = chargerBoutique(dossier.boutique);
  return {
    type: "user.define_outcome",
    description: `decision.md et courrier.md du dossier ${dossier.id}, conformes aux CGV de ${nom}.`,
    rubric: { type: "text", content: lireGrille(dossier.boutique) },
    max_iterations: ITERATIONS_MAX,
  };
}

// Le verdict du correcteur, en français
const RESULTATS: Record<string, string> = {
  satisfied: "satisfait",
  needs_revision: "à reprendre",
  max_iterations_reached: "évaluations épuisées",
  failed: "grille inapplicable",
  interrupted: "interrompu",
};
export const resultatEnFrancais = (resultat: string) => RESULTATS[resultat] ?? resultat;

// Une évaluation qui n’appelle pas de reprise met fin à l’objectif
export const evaluationFinale = (resultat: string) => resultat !== "needs_revision";
