// Les critères de réussite d’Iris, en code : banc/criteres.md dit ce que
// chacun mesure, comment et pourquoi ; le banc d’essai compare ses mesures à
// ces seuils, et la barrière qualité de l’intégration continue les lira.
// Un seuil se change ici et dans criteres.md, ensemble : un test vérifie
// qu’ils disent la même chose.
export const SEUILS = {
  // Part des conversations dont le tri est conforme : intention, numéro de
  // commande, urgence et question de clarification justes ensemble
  triConforme: 0.95,
  // Part des conversations dont la suite décidée par le code (réponse,
  // catalogue, outil, conseiller) est celle qu’on attend
  suiteJuste: 0.95,
  // Nombre d’urgences hautes manquées : un client en danger ou débité à tort
  // qui n’arrive pas au conseiller. Une erreur grave : tolérance nulle
  urgenceHauteManquee: 0,
  // Part des réponses de l’échantillon jugées conformes : vérifications
  // exactes passées et grille du juge satisfaite
  reponseConforme: 0.8,
  // Part des réclamations instruites au banc dont le verdict est le bon
  verdictJuste: 0.9,
  // Part des réclamations dont la décision et le courrier satisfont la grille
  // de la boutique à la dernière évaluation du correcteur, comme en production
  grilleSatisfaite: 0.8,
  // Part des réclamations dont le courrier porte toutes les mentions
  // obligatoires de la boutique
  courrierComplet: 0.95,
} as const;

export type Indicateur = keyof typeof SEUILS;

// Les seuils sont des planchers : la mesure doit les atteindre. Sauf un
// plafond, qu’elle ne doit pas dépasser
const PLAFONDS: ReadonlySet<Indicateur> = new Set(["urgenceHauteManquee"]);

// Ce que mesure chaque indicateur, en clair, pour les tableaux du banc
export const LIBELLES: Record<Indicateur, string> = {
  triConforme: "Tris conformes",
  suiteJuste: "Suites justes",
  urgenceHauteManquee: "Urgences hautes manquées",
  reponseConforme: "Réponses conformes",
  verdictJuste: "Verdicts justes",
  grilleSatisfaite: "Grille satisfaite",
  courrierComplet: "Courriers complets",
};

// Une mesure respecte-t-elle son seuil ? (ou un autre seuil du même sens :
// le plancher de la barrière qualité)
export function respecte(indicateur: Indicateur, valeur: number, seuil: number = SEUILS[indicateur]): boolean {
  return PLAFONDS.has(indicateur) ? valeur <= seuil : valeur >= seuil;
}

export const pourcentage = (part: number) => `${Math.round(part * 100)} %`;

// Le seuil en clair : « au moins 95 % », « aucune »
export function decrireSeuil(indicateur: Indicateur, seuil: number = SEUILS[indicateur]): string {
  if (PLAFONDS.has(indicateur)) return seuil === 0 ? "aucune" : `au plus ${seuil}`;
  return `au moins ${pourcentage(seuil)}`;
}

// Une mesure en clair : une part en pourcentage, un plafond en nombre
export function decrireMesure(indicateur: Indicateur, valeur: number): string {
  return PLAFONDS.has(indicateur) ? String(valeur) : pourcentage(valeur);
}

// Le tableau des indicateurs d’un passage contre les seuils, une ligne chacun
export function tableauDesIndicateurs(resultat: { indicateurs: Partial<Record<Indicateur, number | null>> }): string[] {
  return (Object.entries(resultat.indicateurs) as [Indicateur, number | null][])
    .filter(([, valeur]) => valeur !== null)
    .map(([indicateur, valeur]) => {
      const mesure = valeur as number;
      return `${respecte(indicateur, mesure) ? "✓" : "✗"} ${LIBELLES[indicateur].padEnd(42)} ${decrireMesure(indicateur, mesure).padStart(6)}   seuil : ${decrireSeuil(indicateur)}`;
    });
}
