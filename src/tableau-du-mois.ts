import { evaluerAlertes } from "./alertes.ts";
import { chargerBoutique, listerBoutiques } from "./boutiques.ts";
import { chargerMois } from "./consommation.ts";
import { fenetreDuMois } from "./facture.ts";
import { lireNuits } from "./nuits-du-mois.ts";
import { tableauDeBord } from "./tableau-de-bord.ts";

// Le mois en cours, à Paris : 2026-12
export const moisCourant = (maintenant = new Date()) => maintenant.toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" }).slice(0, 7);

// Le tableau de bord d’un mois et ses alertes, tels que les lisent l’écran du
// back-office et npm run alertes. Un mois passé se lit jusqu’à sa fin, le mois
// en cours jusqu’à maintenant ; le mois simulé, jusqu’à sa fin.
export async function lireTableau(mois: string, simulation: boolean, maintenant = new Date()) {
  const { consommation, client, fermer } = await chargerMois(mois, simulation);
  const nuit = await lireNuits(client, consommation.deploiementNuit, fenetreDuMois(mois));
  const boutiques = listerBoutiques()
    .map((slug) => ({ slug, ...chargerBoutique(slug) }))
    .filter((boutique) => boutique.facturation.debut <= mois);
  const jusquA = simulation ? fenetreDuMois(mois).fin : maintenant.toISOString();
  const tableau = tableauDeBord(boutiques, consommation, nuit, jusquA);
  return { tableau, alertes: evaluerAlertes(tableau), simulation, fermer };
}
