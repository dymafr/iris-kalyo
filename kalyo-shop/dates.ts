// Les dates du back-office, au format AAAA-MM-JJ

// Le jour des démonstrations, figé pour qu’elles donnent toujours le même
// résultat : KALYO_SHOP_AUJOURDHUI=2026-12-24 le change
export const AUJOURDHUI = process.env.KALYO_SHOP_AUJOURDHUI ?? "2026-12-04";

const JOUR = 24 * 60 * 60 * 1000;
// Les jours fériés de la période des commandes de démonstration
const FERIES = ["2026-11-01", "2026-11-11", "2026-12-25", "2027-01-01"];

export function ajouterJours(date: string, jours: number): string {
  return new Date(Date.parse(date) + jours * JOUR).toISOString().slice(0, 10);
}

export function joursEntre(debut: string, fin: string): number {
  return Math.round((Date.parse(fin) - Date.parse(debut)) / JOUR);
}

// Un jour ouvré : du lundi au vendredi, hors jours fériés
function estOuvre(date: string): boolean {
  const jour = new Date(date).getUTCDay();
  return jour !== 0 && jour !== 6 && !FERIES.includes(date);
}

export function ajouterJoursOuvres(date: string, jours: number): string {
  let resultat = date;
  for (let restants = jours; restants > 0; ) {
    resultat = ajouterJours(resultat, 1);
    if (estOuvre(resultat)) restants--;
  }
  return resultat;
}

export function joursOuvresEntre(debut: string, fin: string): number {
  let nombre = 0;
  for (let date = ajouterJours(debut, 1); date <= fin; date = ajouterJours(date, 1)) {
    if (estOuvre(date)) nombre++;
  }
  return nombre;
}
