import { readFileSync, writeFileSync } from "node:fs";
import type { BetaManagedAgentsSession } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";
import { generateur } from "./catalogue.ts";
import { calculerCout } from "./cout.ts";
import type { LigneCout } from "./couts.ts";
import { genererMois } from "./mois.ts";

// Un mois de facturation simulé, novembre 2026, pour la formation. Le chat n’a
// pas de vrai mois de conversations, et l’API Cost Analytics demande une clé
// Admin, que n’a pas une organisation individuelle : le mois est donc écrit
// par un programme, à partir d’une graine fixe, et tout y est cohérent.
//   - le chat : les dix mille conversations de npm run mois, chaque message
//     avec son tri et sa réponse, aux jetons tirés autour de ce que mesure le
//     chat réel ;
//   - les sessions d’Anthropic (réclamations, banc d’essai, nuits, essais) et
//     les dossiers de nuit : simulation/2026-11.json, dans le dépôt ;
//   - le coût de l’espace de travail : la somme de tout cela, rendue par une
//     fausse API Cost Analytics (src/fausse-api-facturation.ts).
// La même commande redonne les mêmes chiffres, sans aucun appel à l’API.

export const FICHIER_SIMULATION = "simulation/2026-11.json";
const GRAINE = 2611;

export interface Simulation {
  mois: string;
  espace: string;
  deploiementNuit: string;
  dossiersDeNuit: Record<string, number>;
  sessions: BetaManagedAgentsSession[];
}

// Le journal des coûts du chat, tiré du mois de conversations
export function journalSimule(graine = GRAINE): LigneCout[] {
  const hasard = generateur(graine + 1);
  const entre = (min: number, max: number) => min + Math.floor(hasard() * (max - min + 1));
  const lignes: LigneCout[] = [];
  for (const conversation of genererMois()) {
    let seconde = entre(8 * 3600, 21 * 3600);
    for (const _message of conversation.messages) {
      seconde += entre(30, 600);
      const heure = new Date(Date.UTC(2026, 10, Number(conversation.le.slice(8)), 0, 0, Math.min(seconde, 86_399)));
      const quand = heure.toISOString().slice(0, 19).replace("T", " ");
      const commun = { boutique: conversation.boutique, client: conversation.id, quand };
      // Le tri, par Claude Haiku 5.5 : une requête, sans cache
      const tri = { input_tokens: entre(950, 1350), output_tokens: entre(25, 45), cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
      lignes.push({ ...commun, ...ligne("tri", "claude-haiku-5-5", [tri]) });
      // La réponse, par Claude Opus 5.5 : un tour, ou deux quand un outil sert
      const tours = hasard() < 0.4 ? 2 : 1;
      const usages = Array.from({ length: tours }, (_, tour) => ({
        input_tokens: entre(2, 20),
        output_tokens: tour < tours - 1 ? entre(60, 90) : entre(120, 320),
        cache_creation_input_tokens: entre(200, 500),
        cache_read_input_tokens: entre(12_600, 13_000),
      }));
      lignes.push({ ...commun, ...ligne("reponse", "claude-opus-5-5", usages) });
    }
  }
  return lignes;
}

type Usage = { input_tokens: number; output_tokens: number; cache_creation_input_tokens: number; cache_read_input_tokens: number };

function ligne(poste: "tri" | "reponse", modele: string, usages: Usage[]) {
  const somme = (cle: keyof Usage) => usages.reduce((total, usage) => total + usage[cle], 0);
  return {
    poste,
    modele,
    requetes: usages.length,
    entree: somme("input_tokens"),
    ecriture: somme("cache_creation_input_tokens"),
    lecture: somme("cache_read_input_tokens"),
    sortie: somme("output_tokens"),
    cout: usages.reduce((total, usage) => total + calculerCout(modele, usage), 0),
  };
}

// Les sessions et les dossiers de nuit du mois simulé, tels que le fichier du
// dépôt les garde (npm run facture -- --ecrire-simulation les réécrit, à l’identique)
export function sessionsSimulees(graine = GRAINE): Simulation {
  const hasard = generateur(graine + 2);
  const entre = (min: number, max: number) => min + Math.floor(hasard() * (max - min + 1));
  const sessions: BetaManagedAgentsSession[] = [];
  let numero = 0;
  const session = (jour: number, agent: string, cents: number | null, metadata: Record<string, string>, deployment_id: string | null = null) => {
    numero += 1;
    const cree = new Date(Date.UTC(2026, 10, jour, entre(6, 18), entre(0, 59))).toISOString();
    sessions.push({
      id: `sesn_simulation_${String(numero).padStart(4, "0")}`,
      type: "session",
      agent: { name: agent },
      created_at: cree,
      updated_at: cree,
      archived_at: null,
      status: cents === null ? "running" : "idle",
      metadata,
      deployment_id,
      usage: { list_cost: cents === null ? null : { amount: String(cents), currency: "USD" } },
    } as unknown as BetaManagedAgentsSession);
  };
  // Les réclamations de chaque boutique, de 0,12 à 0,58 $
  const reclamations: Record<string, number> = { "atelier-lumen": 38, "bivouac-boreal": 29, "thes-de-la-brume": 17 };
  for (const [boutique, nombre] of Object.entries(reclamations)) {
    for (let i = 0; i < nombre; i++) {
      session(entre(1, 30), "Iris Réclamations", entre(12, 58), { boutique, client: `client-${entre(100, 999)}`, commande: `KS-${entre(100_000, 999_999)}` });
    }
  }
  // Une réclamation encore en cours le dernier jour : pas de coût connu
  session(30, "Iris Réclamations", null, { boutique: "atelier-lumen", client: "client-417", commande: "KS-418220" });
  // Le banc d’essai : des réclamations aussi, mais rejouées pour mesurer Iris
  for (let i = 0; i < 24; i++) {
    const boutique = ["atelier-lumen", "bivouac-boreal", "thes-de-la-brume"][i % 3] as string;
    session(entre(1, 30), "Iris Réclamations", entre(30, 70), { banc: `passage-${1 + Math.floor(i / 8)}`, boutique, client: `banc-${i}`, commande: `KS-${entre(100_000, 999_999)}` });
  }
  // Une nuit par jour, de 0,25 à 0,50 $
  for (let jour = 1; jour <= 30; jour++) session(jour, "Iris Nuit", entre(25, 50), {}, "depl_simulation_nuit");
  // La nuit du 17 a échoué : sa session s’est terminée sur une erreur, son coût reste dû
  const nuitEnEchec = sessions.find((s) => s.deployment_id === "depl_simulation_nuit" && s.created_at.startsWith("2026-11-17"));
  if (nuitEnEchec) nuitEnEchec.status = "terminated";
  // Des essais : des sessions lancées depuis la Console, sans boutique
  for (let i = 0; i < 6; i++) session(entre(1, 30), "Iris Réclamations", entre(5, 40), {});
  sessions.sort((a, b) => a.created_at.localeCompare(b.created_at));
  return {
    mois: "2026-11",
    espace: "wrkspc_simulation_iris",
    deploiementNuit: "depl_simulation_nuit",
    dossiersDeNuit: { "atelier-lumen": 61, "bivouac-boreal": 47, "thes-de-la-brume": 26 },
    sessions,
  };
}

export function lireSimulation(fichier = FICHIER_SIMULATION): Simulation {
  return JSON.parse(readFileSync(fichier, "utf8")) as Simulation;
}

export function ecrireSimulation(fichier = FICHIER_SIMULATION) {
  writeFileSync(fichier, `${JSON.stringify(sessionsSimulees(), null, 2)}\n`);
}

