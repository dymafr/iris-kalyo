import "./base-du-mois.ts";
import { deposerAlertes } from "./alertes.ts";
import { montant } from "./facture.ts";
import { lireTableau, moisCourant } from "./tableau-du-mois.ts";

// Les indicateurs du mois et leurs alertes :
//   npm run alertes                          le mois en cours, jusqu’à maintenant
//   npm run alertes -- 2026-11 --simulation  le mois simulé du dépôt
// Un message par boutique concernée est déposé dans donnees/envois/ ; rien
// n’est envoyé. Code de sortie 1 s’il y a au moins une alerte : une tâche
// planifiée peut s’en servir.

const argumentsLus = process.argv.slice(2);
const simulation = argumentsLus.includes("--simulation");
const mois = argumentsLus.find((argument) => !argument.startsWith("--")) ?? moisCourant();

const { tableau, alertes, fermer } = await lireTableau(mois, simulation);
try {
  const jours = tableau.joursEcoules.toLocaleString("fr-FR", { maximumFractionDigits: 1 });
  console.log(`Tableau de bord ${mois}${simulation ? " (mois simulé)" : ""} : ${jours} jours sur ${tableau.joursDuMois}\n`);
  const cents = (valeur: number | null) => (valeur === null ? "–" : montant(Math.round(valeur)));
  // Le coût d’une conversation tient en quelques dixièmes de centime : trois décimales
  const fin = (valeur: number | null) => (valeur === null ? "–" : `${(valeur / 100).toLocaleString("fr-FR", { minimumFractionDigits: 3, maximumFractionDigits: 3 })} $`);
  for (const b of tableau.boutiques) {
    console.log(b.nom);
    console.log(`  conversations ${b.conversations}, ${fin(b.coutParConversation)} l’une, ${b.evolution === null ? "pas de comparaison sur 7 jours" : `${b.evolution > 0 ? "+" : ""}${b.evolution} % sur 7 jours`}`);
    console.log(`  réclamations ${b.reclamations}${b.reclamationsPour100 === null ? "" : ` (${b.reclamationsPour100.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} pour 100 conversations)`}, ${cents(b.coutParReclamation)} l’une`);
    console.log(`  dépense ${montant(b.depense)} sur ${montant(b.attendue)} attendus, projection ${montant(b.projection)}`);
  }
  const { executions, executionsEnEchec, sessions, sessionsEnEchec } = tableau.nuit;
  console.log(`Traitement de nuit : ${executions} exécution(s), ${executionsEnEchec} en échec ; ${sessions} session(s), ${sessionsEnEchec} en échec\n`);

  if (!alertes.length) {
    console.log("Aucune alerte.");
  } else {
    console.log(`${alertes.length} alerte(s)`);
    for (const alerte of alertes) console.log(`  ! ${alerte.nom} : ${alerte.message}`);
    const envois = deposerAlertes(alertes, mois, { mention: simulation ? "[Mois simulé] " : "" });
    console.log("");
    for (const envoi of envois) console.log(`Message déposé : ${envoi}`);
    process.exitCode = 1;
  }
} finally {
  await fermer();
}
