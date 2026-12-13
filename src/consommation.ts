import Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsSession } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";
import { creerClient } from "./client.ts";
import { base } from "./conversations.ts";
import { lireCouts } from "./couts.ts";
import { type Consommation, dansLeMois, fenetreDuMois, type Fenetre } from "./facture.ts";
import { jourAParis, lireIdentifiantsNuit } from "./file-de-nuit.ts";

// Ce qu’Iris a consommé dans un mois : le journal du chat, les sessions de
// l’API, les dossiers de nuit. La facture (npm run facture) et le tableau de
// bord (npm run alertes, écran Tableau de bord) le lisent de la même façon.
// En simulation, le mois simulé du dépôt : le point d’entrée importe
// src/base-du-mois.ts le premier, pour que le journal reste en mémoire.

export interface MoisCharge {
  consommation: Consommation;
  // Le client qui a lu les sessions, pour d’autres lectures du même mois
  client: Anthropic;
  // De quoi lire le coût de l’espace de travail (clé Admin), s’il y en a
  admin: { client: Anthropic; espaces: string[] } | null;
  fermer: () => Promise<void>;
}

// Les sessions créées dans le mois, toutes : réclamations, banc, nuits, essais
async function sessionsDuMois(client: Anthropic, { debut, fin }: Fenetre) {
  const sessions: BetaManagedAgentsSession[] = [];
  for await (const session of client.beta.sessions.list({ include_archived: true, "created_at[gte]": debut, "created_at[lt]": fin })) {
    sessions.push(session);
  }
  return sessions;
}

// Le mois simulé ne s’écrit qu’une fois dans la base en mémoire, et sa fausse
// API ne démarre qu’une fois : le back-office le relit à chaque affichage
let simule: Promise<{ client: Anthropic; espace: string; deploiementNuit: string; dossiersDeNuit: Record<string, number>; mois: string; fermer: () => Promise<void> }> | null = null;

async function preparerSimulation() {
  const { journalSimule, lireSimulation } = await import("./simulation-facturation.ts");
  const { demarrerFausseApiFacturation } = await import("./fausse-api-facturation.ts");
  const donnees = lireSimulation();
  // Le journal simulé, écrit dans la base comme le chat l’écrirait
  const journal = journalSimule();
  const inserer = base.prepare(
    "INSERT INTO couts (quand, boutique, client, poste, modele, requetes, entree, ecriture, lecture, sortie, cout) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  base.exec("BEGIN");
  for (const l of journal) inserer.run(l.quand, l.boutique, l.client, l.poste, l.modele, l.requetes, l.entree, l.ecriture, l.lecture, l.sortie, l.cout);
  base.exec("COMMIT");
  const api = await demarrerFausseApiFacturation(donnees, journal.reduce((total, l) => total + l.cout, 0), journal.reduce((total, l) => total + l.requetes, 0));
  return {
    client: new Anthropic({ apiKey: "cle-factice", baseURL: api.url }),
    espace: donnees.espace,
    deploiementNuit: donnees.deploiementNuit,
    dossiersDeNuit: donnees.dossiersDeNuit,
    mois: donnees.mois,
    fermer: api.fermer,
  };
}

export async function chargerMois(mois: string, simulation: boolean): Promise<MoisCharge> {
  const fenetre = fenetreDuMois(mois);
  let consommation: Consommation;
  let client: Anthropic;
  let admin: MoisCharge["admin"] = null;
  let fermer = async () => {};
  if (simulation) {
    if (process.env.IRIS_BASE !== ":memory:") throw new Error("Le mois simulé s’écrit en mémoire : importez src/base-du-mois.ts en premier");
    const simulee = await (simule ??= preparerSimulation());
    if (simulee.mois !== mois) throw new Error(`Le mois simulé est ${simulee.mois}, pas ${mois}`);
    client = simulee.client;
    admin = { client, espaces: [simulee.espace] };
    fermer = simulee.fermer;
    consommation = { mois, chat: [], sessions: [], deploiementNuit: simulee.deploiementNuit, dossiersDeNuit: simulee.dossiersDeNuit };
  } else {
    client = creerClient();
    const cleAdmin = process.env.ANTHROPIC_ADMIN_KEY;
    // Les espaces d’Iris, séparés par des virgules : celui des agents et celui
    // du chat en production
    const espaces = (process.env.IRIS_ESPACE ?? "").split(",").map((espace) => espace.trim()).filter(Boolean);
    if (cleAdmin && espaces.length) admin = { client: new Anthropic({ apiKey: cleAdmin }), espaces };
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
  // Le même code pour les deux : le journal, puis les sessions par l’API
  consommation.chat = lireCouts(fenetre.debut.slice(0, 10)).filter((ligne) => dansLeMois(ligne.quand, fenetre));
  consommation.sessions = await sessionsDuMois(client, fenetre);
  return { consommation, client, admin, fermer };
}
