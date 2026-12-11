import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { raisonDeLaPause } from "./deploiement.ts";

// La carte d’Iris : chaque composant du produit, où il tourne, ce qu’il
// appelle, l’identité qu’il prend, et sa vérification. Rien de ce qui est
// vérifié ne coûte : des lectures (GET) chez Anthropic, une requête sans jeton
// au serveur MCP et au récepteur, les fichiers du dépôt.

export type Lieu = "poste ou serveur" | "VPS" | "Anthropic" | "GitHub Actions";

export interface Composant {
  nom: string;
  lieu: Lieu;
  // Ce qui le lance ou le décrit dans le dépôt
  source: string;
  appelle: string[];
  identite: string;
  // Un composant requis manquant fait échouer la vérification ; un serveur
  // local arrêté est seulement signalé
  requis: boolean;
}

export const COMPOSANTS: Composant[] = [
  {
    nom: "Widget du chat",
    lieu: "poste ou serveur",
    source: "widget/widget.js",
    appelle: ["Serveur du chat"],
    identite: "aucune : un identifiant de client par boutique",
    requis: false,
  },
  {
    nom: "Serveur du chat",
    lieu: "poste ou serveur",
    source: "npm run serveur",
    appelle: ["API Messages : tri (Claude Haiku 5.5), réponse (Claude Opus 5.5), qui joint le serveur MCP du back-office", "Back-office du conseiller"],
    identite: "clé d’API (ANTHROPIC_API_KEY)",
    requis: false,
  },
  {
    nom: "Back-office du conseiller",
    lieu: "poste ou serveur",
    source: "npm run conseiller",
    appelle: ["Iris Réclamations", "Back-office de Kalyo Shop"],
    identite: "clé d’API (ANTHROPIC_API_KEY)",
    requis: false,
  },
  {
    nom: "Back-office de Kalyo Shop",
    lieu: "VPS",
    source: "deploiement/compose.yaml : kalyo-shop ; sur un poste, npm run kalyo-shop",
    appelle: [],
    identite: "réseau privé de Compose ; aucune sur un poste",
    requis: false,
  },
  {
    nom: "Serveur MCP du back-office",
    lieu: "VPS",
    source: "deploiement/compose.yaml : mcp-kalyo-shop",
    appelle: ["Back-office de Kalyo Shop"],
    identite: "jeton signé par MCP_KALYO_SHOP_SECRET, adresses d’Anthropic seulement",
    requis: true,
  },
  {
    nom: "Iris Réclamations",
    lieu: "Anthropic",
    source: "./agents/iris-reclamations.md",
    appelle: ["Iris Photos", "Iris Transporteur", "Serveur MCP du back-office"],
    identite: "la clé du code qui ouvre la session",
    requis: true,
  },
  {
    nom: "Iris Photos",
    lieu: "Anthropic",
    source: "./agents/photos.md",
    appelle: [],
    identite: "sous-agent d’Iris Réclamations",
    requis: true,
  },
  {
    nom: "Iris Transporteur",
    lieu: "Anthropic",
    source: "./agents/transporteur.md",
    appelle: ["Serveur MCP du back-office"],
    identite: "sous-agent d’Iris Réclamations",
    requis: true,
  },
  {
    nom: "Iris Nuit",
    lieu: "Anthropic",
    source: "./agents/iris-nuit.md",
    appelle: ["Iris Instructeur"],
    identite: "lancée par le traitement de nuit",
    requis: true,
  },
  {
    nom: "Iris Instructeur",
    lieu: "Anthropic",
    source: "./agents/instructeur.md",
    appelle: [],
    identite: "un fil d’Iris Nuit par dossier",
    requis: true,
  },
  {
    nom: "Traitement de nuit",
    lieu: "Anthropic",
    source: "./deployments/nuit.md",
    appelle: ["Iris Nuit", "Récepteur des webhooks"],
    identite: "planifié par Anthropic",
    requis: true,
  },
  {
    nom: "Récepteur des webhooks",
    lieu: "VPS",
    source: "deploiement/compose.yaml : recepteur",
    appelle: ["API des agents gérés", "API Messages : récapitulatif du matin (Claude Opus 5.5)"],
    identite: "clé du compte de service iris-recepteur",
    requis: true,
  },
  {
    nom: "Barrière qualité",
    lieu: "GitHub Actions",
    source: ".github/workflows/banc-d-essai.yml",
    appelle: ["API Messages : tri et suite du jeu de travail"],
    identite: "identité fédérée d’iris-ci, sans clé",
    requis: true,
  },
];

// Le résultat d’une vérification : présent, absent, ou à regarder (un serveur
// local arrêté, un déploiement en pause)
export type Etat = "ok" | "absent" | "attention";
export interface Verification {
  nom: string;
  etat: Etat;
  detail: string;
}

// Ce que la vérification lit : le client, fetch et le dossier du dépôt sont
// donnés, pour la tester sans rien appeler
export interface Contexte {
  client: Pick<Anthropic["beta"], "agents" | "deployments">;
  requete: typeof fetch;
  racine: string;
  env: Record<string, string | undefined>;
}

// claude-lock.json : chemin de la ressource dans le dépôt → son ID chez Anthropic
export function lireVerrou(racine: string): Record<string, string> {
  const chemin = join(racine, "claude-lock.json");
  if (!existsSync(chemin)) return {};
  const verrou = JSON.parse(readFileSync(chemin, "utf8")) as { resources?: Record<string, { id?: string }> };
  return Object.fromEntries(
    Object.entries(verrou.resources ?? {}).flatMap(([cle, ressource]) => (ressource.id ? [[cle, ressource.id]] : [])),
  );
}

// Un serveur répond-il ? Le statut HTTP, ou null sans réponse : ATTENDUS_HTTP dit ce que chacun prouve
async function repond(requete: typeof fetch, adresse: string, options: RequestInit = {}): Promise<number | null> {
  try {
    const reponse = await requete(adresse, { ...options, signal: AbortSignal.timeout(5000) });
    return reponse.status;
  } catch {
    return null;
  }
}

// Ce que prouve chaque réponse du VPS. Un 401 vient du service lui-même :
// il tourne et refuse la requête sans jeton. Un 403 vient de Caddy, qui
// filtre les adresses : le service derrière lui n’a pas été joint
const ATTENDUS_HTTP: Record<number, { etat: Etat; detail: string }> = {
  200: { etat: "ok", detail: "répond (200)" },
  400: { etat: "ok", detail: "répond, refuse une requête vide (400)" },
  401: { etat: "ok", detail: "répond, refuse sans jeton (401)" },
  // derrière Caddy et son nom public ; le serveur MCP seul rend aussi 403 sur un mauvais Host
  403: { etat: "attention", detail: "Caddy refuse cette adresse (403) : le service derrière lui n’est pas joint d’ici" },
  404: { etat: "attention", detail: "Caddy répond, mais pas à cette adresse (404)" },
};

// Le dernier passage local du banc d’essai : les noms des résultats commencent
// par leur heure, le dernier par ordre alphabétique est le plus récent
function dernierPassage(racine: string): { fichier: string; date: Date } | null {
  const dossier = join(racine, "banc/resultats");
  if (!existsSync(dossier)) return null;
  const fichier = readdirSync(dossier).filter((nom) => nom.endsWith(".json")).sort().at(-1);
  return fichier ? { fichier, date: statSync(join(dossier, fichier)).mtime } : null;
}

export async function verifier(composant: Composant, contexte: Contexte): Promise<Verification> {
  const { nom } = composant;
  const resultat = (etat: Etat, detail: string): Verification => ({ nom, etat, detail });
  const { client, requete, racine, env } = contexte;
  const verrou = lireVerrou(racine);

  switch (composant.lieu) {
    case "Anthropic": {
      const id = verrou[composant.source];
      if (!id) return resultat("absent", `pas dans claude-lock.json (${composant.source})`);
      try {
        if (composant.source.startsWith("./deployments/")) {
          const deploiement = await client.deployments.retrieve(id);
          if (deploiement.archived_at) return resultat("absent", `${id}, archivé`);
          if (deploiement.status === "active") return resultat("ok", `${id}, actif`);
          // Une pause à la main est à regarder ; une pause sur erreur est une panne
          const raison = raisonDeLaPause(deploiement) ?? "raison inconnue";
          return resultat(deploiement.paused_reason?.type === "manual" ? "attention" : "absent", `${id}, en pause : ${raison}`);
        }
        const agent = await client.agents.retrieve(id);
        if (agent.archived_at) return resultat("absent", `${id}, archivé`);
        return resultat("ok", `${id}, version ${agent.version}`);
      } catch (erreur) {
        const statut = (erreur as { status?: number }).status;
        return resultat("absent", `${id} introuvable${statut ? ` (${statut})` : ""}`);
      }
    }
    case "VPS": {
      // Sur le réseau privé de Compose, sans port publié : invisible d’ici
      if (composant.nom === "Back-office de Kalyo Shop") return resultat("attention", "sur le réseau privé du VPS : se vérifie depuis le VPS");
      const mcp = env.MCP_KALYO_SHOP_URL;
      if (!mcp) return resultat("absent", "MCP_KALYO_SHOP_URL absente du .env");
      const adresse = composant.nom === "Récepteur des webhooks" ? new URL("/webhooks/anthropic", mcp).href : mcp;
      // Sans jeton ni signature : le serveur doit refuser, et c’est la preuve
      // qu’il tourne. Une requête POST vide, comme un client sans jeton
      const statut = await repond(requete, adresse, { method: "POST" });
      if (statut === null) return resultat("absent", `${new URL(adresse).host} ne répond pas`);
      // Caddy répond, mais pas le service derrière lui
      if (statut >= 500) return resultat("absent", `Caddy répond, le service derrière lui non (${statut})`);
      const attendu = ATTENDUS_HTTP[statut];
      return attendu ? resultat(attendu.etat, attendu.detail) : resultat("attention", `réponse inattendue (${statut})`);
    }
    case "GitHub Actions": {
      if (!existsSync(join(racine, composant.source))) return resultat("absent", `${composant.source} absent`);
      const passage = dernierPassage(racine);
      return passage
        ? resultat("ok", `workflow présent ; dernier passage local du banc : ${passage.fichier}`)
        : resultat("ok", "workflow présent ; aucun passage local du banc");
    }
    case "poste ou serveur": {
      if (composant.nom === "Widget du chat") {
        return existsSync(join(racine, composant.source)) ? resultat("ok", `${composant.source} présent`) : resultat("absent", `${composant.source} absent`);
      }
      const port = composant.nom === "Serveur du chat" ? 3000 : Number(env.PORT_CONSEILLER ?? 3400);
      const statut = await repond(requete, `http://localhost:${port}/`);
      return statut === null ? resultat("attention", `arrêté (http://localhost:${port})`) : resultat("ok", `lancé (http://localhost:${port})`);
    }
  }
}

// Les lignes de la carte : un bloc par lieu, chaque composant avec ce qu’il
// appelle et son identité
export function decrireCarte(composants: Composant[] = COMPOSANTS): string[] {
  const lignes: string[] = [];
  const lieux = [...new Set(composants.map((composant) => composant.lieu))];
  for (const lieu of lieux) {
    lignes.push(`${lieu}`);
    for (const composant of composants.filter((c) => c.lieu === lieu)) {
      lignes.push(`  ${composant.nom} (${composant.source})`);
      if (composant.appelle.length) lignes.push(`    appelle : ${composant.appelle.join(" ; ")}`);
      lignes.push(`    identité : ${composant.identite}`);
    }
  }
  return lignes;
}

const SYMBOLES: Record<Etat, string> = { ok: "✓", absent: "✗", attention: "!" };

// Toutes les vérifications, et le code de sortie : 1 si un composant requis
// manque
export async function verifierTout(contexte: Contexte, composants: Composant[] = COMPOSANTS) {
  const verifications = await Promise.all(composants.map((composant) => verifier(composant, contexte)));
  const manquants = verifications.filter((v, i) => v.etat === "absent" && composants[i]!.requis);
  const lignes = verifications.map((v) => `${SYMBOLES[v.etat]} ${v.nom} : ${v.detail}`);
  lignes.push("", manquants.length ? `Composants requis manquants : ${manquants.map((v) => v.nom).join(", ")}` : "Aucun composant requis ne manque.");
  return { lignes, code: manquants.length ? 1 : 0 };
}
