import "./base-du-mois.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsSession } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";
import { chargerBoutique, listerBoutiques } from "./boutiques.ts";
import { chargerMois } from "./consommation.ts";
import { coutSession } from "./couts-reclamations.ts";
import { enCents, type Facture, factureEnMarkdown, facturer, fenetreDuMois, type Fenetre, montant, rangerSessions, rapprocher } from "./facture.ts";

// La facture de chaque boutique pour un mois, et le rapprochement avec le
// coût de l’espace de travail :
//   npm run facture -- 2026-12                    les vraies données du mois
//   npm run facture -- 2026-12 atelier-lumen      une seule boutique
//   npm run facture -- 2026-11 --simulation       le mois simulé du dépôt
//   npm run facture -- --ecrire-simulation        réécrit simulation/2026-11.json
// Les factures s’écrivent aussi dans factures/<mois>/<slug>.md.

const MENTION_SIMULATION =
  "Mois simulé pour la formation : journal du chat tiré d’une graine fixe, sessions et coût de l’espace servis par une fausse API locale.";

const argumentsLus = process.argv.slice(2);
const simulation = argumentsLus.includes("--simulation");
const [mois, seule] = argumentsLus.filter((argument) => !argument.startsWith("--"));

if (argumentsLus.includes("--ecrire-simulation")) {
  const { ecrireSimulation, FICHIER_SIMULATION } = await import("./simulation-facturation.ts");
  ecrireSimulation();
  console.log(`${FICHIER_SIMULATION} réécrit`);
  process.exit(0);
}
if (!mois) throw new Error("npm run facture -- <AAAA-MM> [boutique] [--simulation]");
const fenetre = fenetreDuMois(mois);


// Le coût de l’espace de travail sur le mois, en cents, par l’API Cost
// Analytics (clé Admin) : une seule ligne, sans regroupement. Au prix public
// (list_amount), comme le journal et les sessions : on compare ce qui est
// comparable ; amount, lui, est après les remises de Kalyo
async function coutDeLEspace(admin: Anthropic, espaces: string[], { debut, fin }: Fenetre) {
  let cents = 0;
  for await (const ligne of admin.beta.organization.analytics.cost.list({ starting_at: debut, ending_at: fin, workspace_ids: espaces })) {
    // au prix public, en centimes : « 41280.000000 » vaut 412,80 $
    cents += Number(ligne.cost.list_amount);
  }
  return Math.round(cents);
}

const { consommation, admin, fermer } = await chargerMois(mois, simulation);

try {
  // Une boutique se facture à partir du mois où elle est cliente
  const boutiques = (seule ? [seule] : listerBoutiques())
    .map((slug) => ({ slug, ...chargerBoutique(slug) }))
    .filter((boutique) => boutique.facturation.debut <= mois);
  const factures = boutiques.map((boutique) => facturer(boutique, consommation));

  const nomDuMois = new Date(`${mois}-15T12:00:00Z`).toLocaleDateString("fr-FR", { month: "long", year: "numeric", timeZone: "UTC" });
  console.log(`Factures de ${nomDuMois}${simulation ? " (mois simulé)" : ""}\n`);
  const largeur = 52;
  const rangee = (libelle: string, cents: number) => console.log(`  ${libelle.padEnd(largeur)}${montant(cents).padStart(14)}`);
  for (const facture of factures) afficher(facture);

  function afficher(facture: Facture) {
    console.log(facture.nom);
    for (const ligne of facture.lignes) rangee(ligne.libelle, ligne.cents);
    rangee("Coût chez Anthropic", facture.coutCents);
    rangee(`Marge de Kalyo (${facture.margePourcent} %)`, facture.margeCents);
    rangee("Forfait mensuel", facture.forfaitCents);
    rangee("Total refacturé", facture.totalCents);
    if (facture.sansCout) console.log(`  ! ${facture.sansCout} session(s) sans coût définitif : à reprendre à la main le mois suivant`);
    console.log("");
  }

  const dossier = `factures/${mois}`;
  mkdirSync(dossier, { recursive: true });
  for (const facture of factures) writeFileSync(`${dossier}/${facture.boutique}.md`, factureEnMarkdown(facture, simulation ? MENTION_SIMULATION : undefined));

  // Ce qui ne revient à aucune boutique : le banc d’essai, les essais
  const { banc, autres } = rangerSessions(consommation.sessions, consommation.deploiementNuit);
  const coutDe = (liste: BetaManagedAgentsSession[]) => enCents(liste.reduce((total, session) => total + (coutSession(session) ?? 0), 0));
  console.log("Hors factures");
  rangee(`Banc d’essai : ${banc.length} session(s)`, coutDe(banc));
  rangee(`Autres sessions (essais, sondes) : ${autres.length}`, coutDe(autres));
  if (admin && !seule) {
    const { attribueCents, espaceCents, ecartCents } = rapprocher(factures, await coutDeLEspace(admin.client, admin.espaces, fenetre));
    console.log(`\nRapprochement avec ${admin.espaces.length > 1 ? "les espaces de travail" : "l’espace de travail"} ${admin.espaces.join(", ")}${simulation ? " (fausse API Cost Analytics)" : ""}`);
    rangee("Coût attribué aux boutiques", attribueCents);
    rangee("Coût de l’espace (API Cost Analytics)", espaceCents);
    rangee("Écart : attribué à aucune boutique", ecartCents);
  } else if (!seule) {
    console.log("\nRapprochement : l’API Cost Analytics demande une clé Admin (ANTHROPIC_ADMIN_KEY) et les espaces d’Iris (IRIS_ESPACE, séparés par des virgules)");
  }
  console.log(`\nFactures écrites dans ${dossier}/`);
} finally {
  await fermer();
}
