import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { COMPOSANTS, type Contexte, decrireCarte, lireVerrou, verifierTout } from "../src/architecture.ts";

// La carte d’Iris, vérifiée sans rien appeler : un faux client des agents
// gérés, un faux fetch et un dépôt factice
const IDS: Record<string, string> = {
  "./agents/iris-reclamations.md": "agent_reclamations",
  "./agents/photos.md": "agent_photos",
  "./agents/transporteur.md": "agent_transporteur",
  "./agents/iris-nuit.md": "agent_nuit",
  "./agents/instructeur.md": "agent_instructeur",
  "./deployments/nuit.md": "depl_nuit",
};

function depot({ verrou = IDS, workflow = true } = {}) {
  const racine = mkdtempSync(join(tmpdir(), "iris-architecture-"));
  writeFileSync(join(racine, "claude-lock.json"), JSON.stringify({ resources: Object.fromEntries(Object.entries(verrou).map(([cle, id]) => [cle, { id }])) }));
  mkdirSync(join(racine, "widget"));
  writeFileSync(join(racine, "widget/widget.js"), "");
  if (workflow) {
    mkdirSync(join(racine, ".github/workflows"), { recursive: true });
    writeFileSync(join(racine, ".github/workflows/banc-d-essai.yml"), "");
  }
  return racine;
}

type Pause = false | "manual" | "error";
function contexte(
  racine: string,
  { pause = false as Pause, statutVps = 401 as number | null, agentsAbsents = [] as string[], archives = [] as string[] } = {},
): Contexte {
  const client = {
    agents: {
      retrieve: async (id: string) => {
        if (agentsAbsents.includes(id)) throw Object.assign(new Error("not found"), { status: 404 });
        return { id, version: 3, archived_at: archives.includes(id) ? "2026-12-10T08:00:00Z" : null };
      },
    },
    deployments: {
      // Un déploiement archivé se dit encore actif : seul archived_at le distingue
      retrieve: async (id: string) => ({
        id,
        status: pause ? "paused" : "active",
        archived_at: archives.includes(id) ? "2026-12-10T08:00:00Z" : null,
        paused_reason: !pause ? null : pause === "manual" ? { type: "manual" } : { type: "error", error: { type: "environment_archived" } },
      }),
    },
  } as unknown as Contexte["client"];
  const requete = (async (adresse: string | URL) => {
    const url = new URL(String(adresse));
    if (url.hostname === "localhost") throw new Error("ECONNREFUSED");
    if (statutVps === null) throw new Error("ENOTFOUND");
    return new Response(null, { status: statutVps });
  }) as typeof fetch;
  return { client, requete, racine, env: { MCP_KALYO_SHOP_URL: "https://mcp.exemple.test/mcp", ANTHROPIC_API_KEY: "sk-ant-api03-secret" } };
}

describe("la carte d’Iris", () => {
  it("place chaque composant et dit ce qu’il appelle, sans aucun secret", () => {
    const carte = decrireCarte().join("\n");
    for (const lieu of ["Anthropic", "VPS", "GitHub Actions", "poste ou serveur"]) assert.match(carte, new RegExp(`^${lieu}$`, "m"));
    assert.match(carte, /Serveur du chat \(npm run serveur\)/);
    assert.match(carte, /identité fédérée d’iris-ci, sans clé/);
    assert.doesNotMatch(carte, /sk-ant-|whsec_/);
  });

  it("chaque composant appelé existe sur la carte, ou est une API d’Anthropic", () => {
    const noms = new Set(COMPOSANTS.map((composant) => composant.nom));
    for (const composant of COMPOSANTS) {
      for (const appele of composant.appelle) assert.ok(noms.has(appele) || appele.startsWith("API "), `${composant.nom} appelle ${appele}`);
    }
  });

  it("lit les ID de claude-lock.json", () => {
    assert.equal(lireVerrou(depot())["./deployments/nuit.md"], "depl_nuit");
    assert.deepEqual(lireVerrou(mkdtempSync(join(tmpdir(), "iris-vide-"))), {});
  });
});

describe("la vérification", () => {
  it("tout répond : code 0, les serveurs locaux arrêtés seulement signalés", async () => {
    const { lignes, code } = await verifierTout(contexte(depot()));
    assert.equal(code, 0);
    assert.ok(lignes.includes("✓ Iris Réclamations : agent_reclamations, version 3"));
    assert.ok(lignes.includes("✓ Serveur MCP du back-office : répond, refuse sans jeton (401)"));
    assert.ok(lignes.includes("! Serveur du chat : arrêté (http://localhost:3000)"));
    assert.equal(lignes.at(-1), "Aucun composant requis ne manque.");
    assert.doesNotMatch(lignes.join("\n"), /sk-ant-/);
  });

  it("un agent absent de claude-lock.json ou introuvable : code 1, nommé", async () => {
    const { [`./agents/photos.md`]: _, ...sansPhotos } = IDS;
    const { lignes, code } = await verifierTout(contexte(depot({ verrou: sansPhotos }), { agentsAbsents: ["agent_transporteur"] }));
    assert.equal(code, 1);
    assert.ok(lignes.includes("✗ Iris Photos : pas dans claude-lock.json (./agents/photos.md)"));
    assert.ok(lignes.includes("✗ Iris Transporteur : agent_transporteur introuvable (404)"));
    assert.equal(lignes.at(-1), "Composants requis manquants : Iris Photos, Iris Transporteur");
  });

  it("le déploiement mis en pause à la main est à regarder, pas manquant", async () => {
    const { lignes, code } = await verifierTout(contexte(depot(), { pause: "manual" }));
    assert.equal(code, 0);
    assert.ok(lignes.includes("! Traitement de nuit : depl_nuit, en pause : mise en pause à la main"));
  });

  it("en pause sur erreur : une panne, code 1", async () => {
    const { lignes, code } = await verifierTout(contexte(depot(), { pause: "error" }));
    assert.equal(code, 1);
    assert.ok(lignes.includes("✗ Traitement de nuit : depl_nuit, en pause : erreur environment_archived"));
  });

  it("un agent ou un déploiement archivé : code 1, nommé", async () => {
    const { lignes, code } = await verifierTout(contexte(depot(), { archives: ["agent_photos", "depl_nuit"] }));
    assert.equal(code, 1);
    assert.ok(lignes.includes("✗ Iris Photos : agent_photos, archivé"));
    assert.ok(lignes.includes("✗ Traitement de nuit : depl_nuit, archivé"));
    assert.equal(lignes.at(-1), "Composants requis manquants : Iris Photos, Traitement de nuit");
  });

  it("un 403 de Caddy est à regarder : le service derrière lui n’est pas joint", async () => {
    const { lignes, code } = await verifierTout(contexte(depot(), { statutVps: 403 }));
    assert.equal(code, 0);
    assert.ok(lignes.includes("! Serveur MCP du back-office : Caddy refuse cette adresse (403) : le service derrière lui n’est pas joint d’ici"));
    assert.ok(lignes.includes("! Back-office de Kalyo Shop : sur le réseau privé du VPS : se vérifie depuis le VPS"));
  });

  it("le VPS muet, ou Caddy sans son service : code 1", async () => {
    const muet = await verifierTout(contexte(depot(), { statutVps: null }));
    assert.equal(muet.code, 1);
    assert.ok(muet.lignes.includes("✗ Récepteur des webhooks : mcp.exemple.test ne répond pas"));
    const sansService = await verifierTout(contexte(depot(), { statutVps: 502 }));
    assert.ok(sansService.lignes.includes("✗ Serveur MCP du back-office : Caddy répond, le service derrière lui non (502)"));
  });

  it("le workflow de la barrière absent : code 1", async () => {
    const { lignes, code } = await verifierTout(contexte(depot({ workflow: false })));
    assert.equal(code, 1);
    assert.ok(lignes.includes("✗ Barrière qualité : .github/workflows/banc-d-essai.yml absent"));
  });
});
