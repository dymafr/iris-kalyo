import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsSessionEvent } from "@anthropic-ai/sdk/resources/beta/sessions/events";
import type { BetaManagedAgentsSession } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";
import { demarrerFausseApiNuit } from "../src/fausse-api-nuit.ts";
import { bilanSession, couvertureParJournee, decrireBilan, taux } from "../src/suivi-executions.ts";

// Ce qu’ont donné les nuits : des sessions simulées, relues dans leurs
// événements, et une file où des dossiers sont restés sans décision
const session = (statut: BetaManagedAgentsSession["status"], centimes: string | null) =>
  ({ id: "sesn_test", status: statut, usage: centimes ? { list_cost: { amount: centimes, currency: "USD" } } : {} }) as BetaManagedAgentsSession;
const evenements = (...liste: object[]) => liste as BetaManagedAgentsSessionEvent[];
const repos = (raison: string) => ({ type: "session.status_idle", stop_reason: { type: raison } });
const reposDuFil = (fil: string, raison: string) => ({ type: "session.thread_status_idle", agent_name: "Iris Instructeur", session_thread_id: fil, stop_reason: { type: raison } });

describe("le bilan d’une session de nuit", () => {
  it("une nuit qui finit son travail : pas en échec, même avec un fil qui a échoué", () => {
    const bilan = bilanSession(
      session("idle", "142"),
      evenements(
        { type: "workflow_run.created", workflow_run_id: "wrun_1", name: "Nuit du 9 décembre 2026", phases: [] },
        reposDuFil("sthr_1", "end_turn"),
        reposDuFil("sthr_2", "retries_exhausted"),
        { type: "workflow_run.status_ended", workflow_run_id: "wrun_1", result: { type: "completed" } },
        repos("end_turn"),
      ),
    );
    assert.equal(bilan.enEchec, false);
    assert.deepEqual(bilan.filsEnEchec, ["Iris Instructeur (sthr_2) : retries_exhausted"]);
    assert.equal(decrireBilan(bilan), "au repos (end_turn) · run « Nuit du 9 décembre 2026 » terminé · 1 fil en échec · 1.42 $");
  });

  it("une nuit arrêtée par son budget : en échec, et son run reste ouvert", () => {
    const bilan = bilanSession(
      session("idle", "303"),
      evenements(
        { type: "workflow_run.created", workflow_run_id: "wrun_1", name: "Nuit du 8 décembre 2026", phases: [] },
        reposDuFil("sthr_1", "budget_reached"),
        repos("budget_reached"),
      ),
    );
    assert.equal(bilan.enEchec, true);
    assert.deepEqual(bilan.filsEnEchec, []);
    assert.equal(decrireBilan(bilan), "au repos (budget_reached) · run « Nuit du 8 décembre 2026 » ouvert · 0 fil en échec · 3.03 $");
  });

  it("une session en cours n’a pas échoué ; une session terminée, si", () => {
    assert.equal(bilanSession(session("running", null), evenements()).enEchec, false);
    assert.equal(bilanSession(session("terminated", "12"), evenements(repos("end_turn"))).enEchec, true);
    assert.equal(decrireBilan(bilanSession(session("running", null), evenements())), "en cours · 0 fil en échec · coût inconnu");
  });

  it("un run en erreur garde son type d’erreur", () => {
    const { runs } = bilanSession(
      session("idle", "80"),
      evenements(
        { type: "workflow_run.created", workflow_run_id: "wrun_1", name: "Nuit", phases: [] },
        { type: "workflow_run.status_ended", workflow_run_id: "wrun_1", result: { type: "error", error: { type: "timeout_error", message: "" } } },
      ),
    );
    assert.deepEqual(runs, [{ nom: "Nuit", resultat: "en erreur (timeout_error)" }]);
  });

  it("les taux : en échec sur le total, arrondis au pour cent", () => {
    assert.equal(taux(1, 3), "1 sur 3 (33 %)");
    assert.equal(taux(0, 4), "0 sur 4 (0 %)");
    assert.equal(taux(0, 0), "aucune");
  });
});

describe("les dossiers non couverts", () => {
  let api: Awaited<ReturnType<typeof demarrerFausseApiNuit>>;
  let client: Anthropic;
  before(async () => {
    api = await demarrerFausseApiNuit();
    client = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 });
    const ecrire = (path: string) => client.beta.memoryStores.memories.create("memstore_faux_nuit", { path, content: "…" });
    for (const dossier of ["KS-105101", "KS-203501", "KS-301601"]) {
      await ecrire(`/a-instruire/2026-12-07/${dossier}.md`);
      await ecrire(`/instruites/2026-12-07/${dossier}.md`);
    }
    for (const dossier of ["KS-105108", "KS-203531", "KS-301604"]) await ecrire(`/a-instruire/2026-12-08/${dossier}.md`);
    await ecrire("/instruites/2026-12-08/KS-105108.md");
    // Une décision rangée sous une autre journée ne couvre pas le dossier
    await ecrire("/instruites/2026-12-09/KS-301604.md");
  });
  after(() => api.fermer());

  it("par journée déposée : les dossiers, et ceux sans décision au même chemin", async () => {
    assert.deepEqual(Object.fromEntries(await couvertureParJournee(client, "memstore_faux_nuit")), {
      "2026-12-07": { dossiers: 3, nonCouverts: [] },
      "2026-12-08": { dossiers: 3, nonCouverts: ["KS-203531", "KS-301604"] },
    });
  });
});
