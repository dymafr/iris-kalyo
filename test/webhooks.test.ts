import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as attendre } from "node:timers/promises";
import { after, before, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import Fastify, { type FastifyInstance } from "fastify";
import { Webhook } from "standardwebhooks";
import { ouvrirRegistre } from "../conseiller/registre.ts";
import { routeWebhooks } from "../conseiller/webhooks.ts";
import { DEPLOIEMENT_FAUX, demarrerFausseApiNuit } from "../src/fausse-api-nuit.ts";

// Le récepteur des webhooks : chaque livraison signée comme l’API la signe
// (Standard Webhooks, la bibliothèque qu’unwrap() utilise déjà), contre une
// fausse API qui rend les objets à relire
const SECRET = `whsec_${Buffer.from("secret-des-webhooks-de-test").toString("base64")}`;
const AUTRE_SECRET = `whsec_${Buffer.from("un-autre-secret").toString("base64")}`;
let numero = 0;

// Une livraison : le corps, et ses trois en-têtes signés
function livraison(type: string, id: string, { secret = SECRET, date = new Date(), evenement = `whe_${(numero += 1)}` } = {}) {
  const corps = JSON.stringify({
    type: "event",
    id: evenement,
    created_at: date.toISOString(),
    data: { type, id, organization_id: "org_test", workspace_id: "wrkspc_test" },
  });
  const entetes = {
    "content-type": "application/json",
    "webhook-id": evenement,
    "webhook-timestamp": String(Math.floor(date.getTime() / 1000)),
    "webhook-signature": new Webhook(secret).sign(evenement, date, corps),
  };
  return { corps, entetes };
}

const idle = (raison: string) => ({ type: "session.status_idle", stop_reason: { type: raison } });

describe("le récepteur des webhooks", () => {
  let api: Awaited<ReturnType<typeof demarrerFausseApiNuit>>;
  let app: FastifyInstance;
  const journal: string[] = [];
  const alertes: string[] = [];
  const nuitsTerminees: string[] = [];

  const envoyer = (envoi: ReturnType<typeof livraison>) =>
    app.inject({ method: "POST", url: "/webhooks/anthropic", headers: envoi.entetes, payload: envoi.corps });
  // Le traitement suit la réponse : on attend sa ligne de journal
  async function ligneDe(id: string): Promise<string> {
    for (let essai = 0; essai < 50; essai += 1) {
      const ligne = journal.find((texte) => texte.includes(` ${id} : `));
      if (ligne) return ligne;
      await attendre(10);
    }
    throw new Error(`Aucune ligne pour ${id}`);
  }

  before(async () => {
    api = await demarrerFausseApiNuit({
      deploiement: { status: "paused", paused_reason: { type: "error", error: { type: "environment_archived_error" } } },
      executions: [
        { type: "deployment_run", id: "drun_ko", deployment_id: DEPLOIEMENT_FAUX, created_at: "2026-12-10T03:00:04Z", error: { type: "environment_archived_error", message: "archivé" }, session_id: null, trigger_context: { type: "schedule", scheduled_at: "2026-12-10T03:00:00Z" } },
        { type: "deployment_run", id: "drun_ok", deployment_id: DEPLOIEMENT_FAUX, created_at: "2026-12-09T03:00:03Z", error: null, session_id: "sesn_nuit", trigger_context: { type: "schedule", scheduled_at: "2026-12-09T03:00:00Z" } },
      ],
      sessions: [
        {
          session: { id: "sesn_nuit", deployment_id: DEPLOIEMENT_FAUX },
          evenements: [
            { type: "workflow_run.created", workflow_run_id: "wrun_1", name: "Nuit", phases: [] },
            idle("end_turn"),
            { type: "workflow_run.status_ended", workflow_run_id: "wrun_1", result: { type: "completed" } },
            { type: "session.status_running" },
            idle("end_turn"),
          ],
        },
        {
          session: { id: "sesn_run_ouvert", deployment_id: DEPLOIEMENT_FAUX },
          evenements: [{ type: "workflow_run.created", workflow_run_id: "wrun_2", name: "Nuit", phases: [] }, idle("end_turn")],
        },
        { session: { id: "sesn_conseiller", deployment_id: null }, evenements: [idle("end_turn")] },
      ],
    });
    const anthropic = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", webhookKey: SECRET, maxRetries: 0 });
    app = Fastify();
    await app.register(routeWebhooks, {
      anthropic,
      registre: ouvrirRegistre(join(mkdtempSync(join(tmpdir(), "iris-webhooks-")), "iris.sqlite")),
      deploiement: DEPLOIEMENT_FAUX,
      journal: (ligne) => journal.push(ligne),
      alerter: (message) => alertes.push(message),
      surNuitTerminee: (session) => void nuitsTerminees.push(session.id),
    });
  });
  after(async () => {
    await app.close();
    await api.fermer();
  });

  it("une signature fausse : 400, rien n’est traité", async () => {
    const reponse = await envoyer(livraison("deployment_run.succeeded", "drun_ok", { secret: AUTRE_SECRET }));
    assert.equal(reponse.statusCode, 400);
    assert.deepEqual(journal, ["webhook refusé : signature invalide ou trop ancienne"]);
  });

  it("une charge de plus de 5 minutes : 400", async () => {
    const reponse = await envoyer(livraison("deployment_run.succeeded", "drun_ok", { date: new Date(Date.now() - 6 * 60_000) }));
    assert.equal(reponse.statusCode, 400);
  });

  it("une exécution planifiée réussie : 200, puis la session relue", async () => {
    const reponse = await envoyer(livraison("deployment_run.succeeded", "drun_ok"));
    assert.equal(reponse.statusCode, 200);
    assert.equal(await ligneDe("drun_ok"), "deployment_run.succeeded drun_ok : session sesn_nuit");
  });

  it("une nouvelle livraison du même événement : 200, et pas de second traitement", async () => {
    const envoi = livraison("deployment_run.failed", "drun_ko", { evenement: "whe_double" });
    assert.equal((await envoyer(envoi)).statusCode, 200);
    await ligneDe("drun_ko");
    assert.equal((await envoyer(livraison("deployment_run.failed", "drun_ko", { evenement: "whe_double" }))).statusCode, 200);
    assert.deepEqual(alertes, ["exécution drun_ko en échec : environment_archived_error"]);
    assert.ok(journal.includes("deployment_run.failed drun_ko : déjà reçu (whe_double)"));
  });

  it("un déploiement mis en pause par une erreur : une alerte, avec la raison", async () => {
    await envoyer(livraison("deployment.paused", DEPLOIEMENT_FAUX));
    assert.equal(await ligneDe(DEPLOIEMENT_FAUX), `deployment.paused ${DEPLOIEMENT_FAUX} : alerte, Traitement de nuit en pause : erreur environment_archived_error`);
  });

  it("une session de nuit au repos, sans run ouvert : la nuit est terminée", async () => {
    await envoyer(livraison("session.status_idled", "sesn_nuit"));
    assert.equal(await ligneDe("sesn_nuit"), "session.status_idled sesn_nuit : nuit terminée");
    assert.deepEqual(nuitsTerminees, ["sesn_nuit"]);
  });

  it("un repos pendant un run, une session hors de la nuit, un autre type : rien de plus", async () => {
    await envoyer(livraison("session.status_idled", "sesn_run_ouvert"));
    await envoyer(livraison("session.status_idled", "sesn_conseiller"));
    await envoyer(livraison("agent.updated", "agent_1"));
    assert.equal(await ligneDe("sesn_run_ouvert"), "session.status_idled sesn_run_ouvert : au repos, travail en cours");
    assert.equal(await ligneDe("sesn_conseiller"), "session.status_idled sesn_conseiller : hors du traitement de nuit, ignorée");
    assert.equal(await ligneDe("agent_1"), "agent.updated agent_1 : ignoré");
    assert.deepEqual(nuitsTerminees, ["sesn_nuit"]);
  });

  it("les routes JSON d’à côté gardent leur corps lu en JSON", async () => {
    const voisin = Fastify();
    await voisin.register(routeWebhooks, { anthropic: new Anthropic({ apiKey: "cle-factice" }), registre: ouvrirRegistre(":memory:"), deploiement: DEPLOIEMENT_FAUX });
    voisin.post("/api/echo", async (requete) => requete.body);
    const reponse = await voisin.inject({ method: "POST", url: "/api/echo", payload: { dossier: "KS-105101" } });
    assert.deepEqual(reponse.json(), { dossier: "KS-105101" });
    await voisin.close();
  });
});
