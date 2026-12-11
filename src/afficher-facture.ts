import "./base-du-mois.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsSession } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";
import { chargerBoutique, listerBoutiques } from "./boutiques.ts";
import { creerClient } from "./client.ts";
import { base } from "./conversations.ts";
import { lireCouts } from "./couts.ts";
import { coutSession } from "./couts-reclamations.ts";
import { type Consommation, dansLeMois, enCents, type Facture, factureEnMarkdown, facturer, fenetreDuMois, type Fenetre, montant, rangerSessions, rapprocher } from "./facture.ts";
import { jourAParis, lireIdentifiantsNuit } from "./file-de-nuit.ts";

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


// Les sessions créées dans le mois, toutes : réclamations, banc, nuits, essais
async function sessionsDuMois(client: Anthropic, { debut, fin }: Fenetre) {
  const sessions: BetaManagedAgentsSession[] = [];
  for await (const session of client.beta.sessions.list({ include_archived: true, "created_at[gte]": debut, "created_at[lt]": fin })) {
    sessions.push(session);
  }
  return sessions;
}

// Le coût de l’espace de travail sur le mois, en cents, par l’API Cost
// Analytics (clé Admin) : une seule ligne, sans regroupement. Au prix public
// (list_amount), comme le journal et les sessions : on compare ce qui est
// comparable ; amount, lui, est après les remises de Kalyo
async function coutDeLEspace(admin: Anthropic, espace: string, { debut, fin }: Fenetre) {
  let cents = 0;
  for await (const ligne of admin.beta.organization.analytics.cost.list({ starting_at: debut, ending_at: fin, workspace_ids: [espace] })) {
    // au prix public, en centimes : « 41280.000000 » vaut 412,80 $
    cents += Number(ligne.cost.list_amount);
  }
  return Math.round(cents);
}

let consommation: Consommation;
let client: Anthropic;
let admin: { client: Anthropic; espace: string } | undefined;
let fermer = async () => {};

if (simulation) {
  const { journalSimule, lireSimulation } = await import("./simulation-facturation.ts");
  const { demarrerFausseApiFacturation } = await import("./fausse-api-facturation.ts");
  const donnees = lireSimulation();
  if (donnees.mois !== mois) throw new Error(`Le mois simulé est ${donnees.mois}, pas ${mois}`);
  // Le journal simulé, écrit dans la base comme le chat l’écrirait
  const journal = journalSimule();
  const inserer = base.prepare(
    "INSERT INTO couts (quand, boutique, client, poste, modele, requetes, entree, ecriture, lecture, sortie, cout) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  base.exec("BEGIN");
  for (const l of journal) inserer.run(l.quand, l.boutique, l.client, l.poste, l.modele, l.requetes, l.entree, l.ecriture, l.lecture, l.sortie, l.cout);
  base.exec("COMMIT");
  const api = await demarrerFausseApiFacturation(donnees, journal.reduce((total, l) => total + l.cout, 0), journal.reduce((total, l) => total + l.requetes, 0));
  fermer = api.fermer;
  client = new Anthropic({ apiKey: "cle-factice", baseURL: api.url });
  admin = { client, espace: donnees.espace };
  consommation = { mois, chat: [], sessions: [], deploiementNuit: donnees.deploiementNuit, dossiersDeNuit: donnees.dossiersDeNuit };
} else {
  client = creerClient();
  const cleAdmin = process.env.ANTHROPIC_ADMIN_KEY;
  const espace = process.env.IRIS_ESPACE;
  if (cleAdmin && espace) admin = { client: new Anthropic({ apiKey: cleAdmin }), espace };
  // Les dossiers que la nuit a instruits : ceux déposés depuis l’espace client
  // dans le mois, jour de Paris (src/file-de-nuit.ts)
  const { chargerDossier, listerDossiers } = await import("./reclamations.ts");
  const dossiersDeNuit: Record<string, number> = {};
  for (const dossier of listerDossiers().map(chargerDossier)) {
    if (dossier.origine || dossier.id !== dossier.commande || jourAParis(dossier.deposeLe).slice(0, 7) !== mois) continue;
    dossiersDeNuit[dossier.boutique] = (dossiersDeNuit[dossier.boutique] ?? 0) + 1;
  }
  consommation = { mois, chat: [], sessions: [], deploiementNuit: lireIdentifiantsNuit().deploiement, dossiersDeNuit };
}

try {
  // Le même code pour les deux : le journal, puis les sessions par l’API
  consommation.chat = lireCouts(fenetre.debut.slice(0, 10)).filter((ligne) => dansLeMois(ligne.quand, fenetre));
  consommation.sessions = await sessionsDuMois(client, fenetre);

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
    const { attribueCents, espaceCents, ecartCents } = rapprocher(factures, await coutDeLEspace(admin.client, admin.espace, fenetre));
    console.log(`\nRapprochement avec l’espace de travail ${admin.espace}${simulation ? " (fausse API Cost Analytics)" : ""}`);
    rangee("Coût attribué aux boutiques", attribueCents);
    rangee("Coût de l’espace (API Cost Analytics)", espaceCents);
    rangee("Écart : attribué à aucune boutique", ecartCents);
  } else if (!seule) {
    console.log("\nRapprochement : l’API Cost Analytics demande une clé Admin (ANTHROPIC_ADMIN_KEY) et l’espace (IRIS_ESPACE)");
  }
  console.log(`\nFactures écrites dans ${dossier}/`);
} finally {
  await fermer();
}
