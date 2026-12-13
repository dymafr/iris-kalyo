import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { FICHIER_AGENT, FICHIER_ENVIRONNEMENT } from "../src/agent-gere.ts";
import { demarrerFausseApiLimites, ESPACE_SIMULE, LIMITES_SIMULEES } from "../src/fausse-api-limites.ts";
import { controlerBarriere, controlerBoutiques, controlerCles, controlerDebits, controlerEspace, controlerNuit, controlerRessources, controlerVersion } from "../src/production.ts";

// La liste de contrôle d’une mise en production, sur des fichiers factices
const dossier = () => mkdtempSync(join(tmpdir(), "production-"));

const verrou = (version?: string) => {
  const chemin = join(dossier(), "claude-lock.json");
  writeFileSync(chemin, JSON.stringify({ version: 1, resources: { [FICHIER_AGENT]: { kind: "agent", id: "agent_011", ...(version && { version }) }, [FICHIER_ENVIRONNEMENT]: { kind: "environment", id: "env_011" } } }));
  return chemin;
};

const barriere = (commit: string, triConforme: number) => ({
  type: "conversations",
  etiquette: "barriere",
  // Le tri d’Iris jusqu’à C20-L07 : Claude Haiku 5.5, effort bas (absent des
  // résultats d’avant C20-L07)
  configuration: { commit, modeleTri: "claude-haiku-5-5" },
  cas: [],
  indicateurs: { triConforme, suiteJuste: 0.95, urgenceHauteManquee: 0 },
  mesures: { numerosInventes: 0, erreurs: 0 },
});

describe("la liste de contrôle de la production", () => {
  test("les quatre boutiques du dépôt passent, avec leurs plafonds", () => {
    const points = controlerBoutiques();
    assert.equal(points.length, 4);
    assert.ok(points.every(({ etat }) => etat === "ok"));
    assert.match(points[0]?.detail ?? "", /messages par minute, \d+ caractères ; réclamation plafonnée à \d+,\d\d \$/);
  });

  test("l’agent des réclamations : épinglé sur la version du verrou, sinon à corriger", () => {
    assert.deepEqual(controlerVersion(verrou("2")), { libelle: "Agent des réclamations épinglé", etat: "ok", detail: "agent_011, version 2" });
    assert.equal(controlerVersion(verrou()).etat, "à corriger");
    assert.equal(controlerVersion(join(dossier(), "claude-lock.json")).etat, "à corriger");
  });

  test("le traitement de nuit a son plafond par exécution", () => {
    assert.deepEqual(controlerNuit(), { libelle: "Traitement de nuit plafonné", etat: "ok", detail: "3,00 $ par exécution, au prix public" });
    const sansBudget = join(dossier(), "nuit.md");
    writeFileSync(sansBudget, "---\nname: Traitement de nuit\n---\n");
    assert.equal(controlerNuit(sansBudget).etat, "à corriger");
  });

  test("une clé Admin dans l’environnement est à corriger, et sa valeur ne s’affiche jamais", () => {
    assert.deepEqual(controlerCles({ ANTHROPIC_API_KEY: "sk-ant-api-factice" }).map(({ etat }) => etat), ["ok", "ok"]);
    const [admin] = controlerCles({ ANTHROPIC_API_KEY: "sk-ant-api-factice", AUTRE: "sk-ant-admin-factice" });
    assert.equal(admin?.etat, "à corriger");
    assert.equal(admin?.detail, "présente dans AUTRE");
    assert.equal(controlerCles({})[1]?.etat, "à corriger");
  });

  test("la barrière : franchie sur le commit à déployer, refusée, mesurée sur un autre, ou jamais passée", () => {
    const resultats = dossier();
    assert.equal(controlerBarriere(resultats, "abc1234").etat, "à corriger");
    writeFileSync(join(resultats, "2026-12-12T09-00-barriere.json"), JSON.stringify(barriere("abc1234", 0.9)));
    assert.equal(controlerBarriere(resultats, "abc1234").etat, "ok");
    assert.equal(controlerBarriere(resultats, "def5678").etat, "à corriger");
    writeFileSync(join(resultats, "2026-12-12T10-00-barriere.json"), JSON.stringify(barriere("abc1234", 0.5)));
    assert.match(controlerBarriere(resultats, "abc1234").detail, /barrière refusée/);
  });

  test("la barrière : passée avec le tri qui sera déployé", () => {
    const resultats = dossier();
    writeFileSync(join(resultats, "2026-12-13T09-00-barriere.json"), JSON.stringify(barriere("abc1234", 0.9)));
    const qualite = { modeleTri: "claude-opus-5-5", effortTri: "high" as const };
    const point = controlerBarriere(resultats, "abc1234", qualite);
    assert.equal(point.etat, "à corriger");
    assert.equal(point.detail, "2026-12-13T09-00-barriere.json trie avec claude-haiku-5-5 en effort low, pas claude-opus-5-5 en effort high");
    const passage = barriere("abc1234", 1);
    writeFileSync(join(resultats, "2026-12-13T10-00-barriere.json"), JSON.stringify({ ...passage, configuration: { ...passage.configuration, ...qualite } }));
    assert.equal(controlerBarriere(resultats, "abc1234", qualite).etat, "ok");
  });

  test("l’espace de la clé se lit dans l’en-tête d’une lecture gratuite", async () => {
    const serveur = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json", "anthropic-workspace-id": "wrkspc_production" });
      res.end(JSON.stringify({ data: [], has_more: false, first_id: null, last_id: null }));
    });
    await new Promise<void>((pret) => serveur.listen(0, "127.0.0.1", pret));
    const client = new Anthropic({ apiKey: "cle-factice", baseURL: `http://127.0.0.1:${(serveur.address() as AddressInfo).port}` });
    try {
      assert.equal((await controlerEspace(client, "wrkspc_production")).etat, "ok");
      assert.equal((await controlerEspace(client, "wrkspc_autre")).detail, "wrkspc_production, attendu wrkspc_autre");
    } finally {
      serveur.close();
    }
  });

  test("les limites de débit : propres à l’espace pour chaque modèle d’Iris, sinon à corriger", async () => {
    const vus: string[] = [];
    const limite = (source: string, type: string, value: number) => ({ type, value, org_limit: value * 10, source: { type: source } });
    const serveur = createServer((req, res) => {
      vus.push(req.url ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url?.startsWith("/v1/organizations/workspaces/wrkspc_prod/rate_limits")) {
        res.end(JSON.stringify({ data: [
          { type: "workspace_rate_limit", workspace_id: "wrkspc_prod", rate_limit_id: "rl_1", group: { type: "model_group" }, models: ["claude-opus-5-5"], limits: [limite("workspace", "requests_per_minute", 50), limite("organization", "output_tokens_per_minute", 2_000_000)] },
          { type: "workspace_rate_limit", workspace_id: "wrkspc_prod", rate_limit_id: "rl_2", group: { type: "model_group" }, models: ["claude-haiku-5-5"], limits: [limite("organization", "requests_per_minute", 13_000)] },
        ], has_more: false, first_id: null, last_id: null }));
      } else res.end(JSON.stringify({ id: "wrkspc_prod", type: "workspace", name: "iris-production" }));
    });
    await new Promise<void>((pret) => serveur.listen(0, "127.0.0.1", pret));
    const admin = new Anthropic({ apiKey: "cle-admin-factice", baseURL: `http://127.0.0.1:${(serveur.address() as AddressInfo).port}` });
    try {
      const [haiku, opus] = await controlerDebits(admin, "wrkspc_prod", ["claude-haiku-5-5", "claude-opus-5-5"]);
      assert.equal(haiku?.etat, "à corriger");
      assert.deepEqual(opus, { libelle: "Débit de claude-opus-5-5 dans iris-production", etat: "ok", detail: "requests_per_minute 50" });
      assert.ok(vus.some((url) => url.includes("include_inherited=true") && url.includes("group_type=model_group")));
    } finally {
      serveur.close();
    }
  });

  test("documents et profils : chacun doit exister là où mène la clé", async () => {
    const connus = new Set(["file_prod", "uprof_prod"]);
    const serveur = createServer((req, res) => {
      const id = req.url?.split("?")[0]?.split("/").at(-1) ?? "";
      if (!connus.has(id)) {
        res.writeHead(404, { "content-type": "application/json" });
        return res.end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: "introuvable" } }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id, type: id.startsWith("file") ? "file" : "user_profile" }));
    });
    await new Promise<void>((pret) => serveur.listen(0, "127.0.0.1", pret));
    const client = new Anthropic({ apiKey: "cle-factice", baseURL: `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`, maxRetries: 0 });
    const fichiers = join(dossier(), "fichiers.local.json");
    try {
      const sansRien = await controlerRessources(client, { fichiers, profils: {} });
      assert.deepEqual(sansRien.map(({ etat }) => etat), ["ok", "à corriger"]);
      writeFileSync(fichiers, JSON.stringify({ "atelier-lumen": { "cgv.md": "file_prod", "politique-de-retour.pdf": "file_dev" } }));
      const [documents, profils] = await controlerRessources(client, { fichiers, profils: { "atelier-lumen": "uprof_prod" } });
      assert.equal(documents?.detail, "1 sur 2 absents de l’espace de la clé : npm run televerser avec cette clé");
      assert.equal(profils?.etat, "ok");
    } finally {
      serveur.close();
    }
  });

  test("la fausse API Rate Limits : les valeurs de la Console, et un modèle sans limite propre", async () => {
    const sansOpus = LIMITES_SIMULEES.map(({ models, limits }) => ({ models, limits: models.includes("claude-opus-5-5") ? limits.map(([t, v, o]) => [t, v, o, false] as [string, number, number, boolean]) : limits }));
    for (const [limites, attendus] of [[LIMITES_SIMULEES, ["ok", "ok"]], [sansOpus, ["ok", "à corriger"]]] as const) {
      const fausse = await demarrerFausseApiLimites(limites);
      try {
        const points = await controlerDebits(new Anthropic({ apiKey: "cle-admin-factice", baseURL: fausse.url }), ESPACE_SIMULE.id, ["claude-haiku-5-5", "claude-opus-5-5"]);
        assert.deepEqual(points.map(({ etat }) => etat), attendus);
      } finally {
        await fausse.fermer();
      }
    }
  });
});
