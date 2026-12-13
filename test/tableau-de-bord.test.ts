import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { BetaManagedAgentsSessionEvent } from "@anthropic-ai/sdk/resources/beta/sessions/events";
import type { BetaManagedAgentsSession } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";

// Une base en mémoire, avant de charger les modules qui l’ouvrent
process.env.IRIS_BASE = ":memory:";
const { chargerBoutique } = await import("../src/boutiques.ts");
const { tableauDeBord } = await import("../src/tableau-de-bord.ts");
const { deposerAlertes, evaluerAlertes } = await import("../src/alertes.ts");
const { compterNuits } = await import("../src/nuits-du-mois.ts");
const { bilanSession } = await import("../src/suivi-executions.ts");

// Atelier Lumen attend 50 $ par mois
const lumen = { slug: "atelier-lumen", ...chargerBoutique("atelier-lumen") };

const session = (cents: number | null, metadata: Record<string, string>, extra: Partial<BetaManagedAgentsSession> = {}) =>
  ({ id: `sesn_${Math.random()}`, created_at: "2026-11-10T10:00:00Z", status: "idle", metadata, deployment_id: null, usage: { list_cost: cents === null ? null : { amount: String(cents), currency: "USD" } }, ...extra }) as unknown as BetaManagedAgentsSession;

// n conversations d’un jour, chacune à cout dollars
const conversations = (jour: string, n: number, cout: number, prefixe = jour) =>
  Array.from({ length: n }, (_, i) => ({ boutique: "atelier-lumen", client: `${prefixe}-${i}`, quand: `${jour} 10:00:00`, poste: "reponse" as const, modele: "claude-opus-5-5", requetes: 1, entree: 0, ecriture: 0, lecture: 0, sortie: 0, cout }));

// Les nuits d’un mois sans histoire
const calmes = { executions: 30, executionsEnEchec: 0, sessions: 30, sessionsEnEchec: 0 };

// Une session de nuit relue comme npm run executions : son état, son dernier repos
const nuit = (statut: BetaManagedAgentsSession["status"], raison: string | null, archived_at: string | null = null) =>
  bilanSession(
    { id: "sesn_nuit", status: statut, archived_at, usage: {} } as unknown as BetaManagedAgentsSession,
    (raison ? [{ type: "session.status_idle", stop_reason: { type: raison } }] : []) as unknown as BetaManagedAgentsSessionEvent[],
  );
const sansErreur = { error: null };
const sansSession = { error: { type: "environment_archived_error" as const, message: "L’environnement est archivé" } };

const mois = (chat: ReturnType<typeof conversations>, sessions: BetaManagedAgentsSession[] = []) => ({ mois: "2026-11", chat, sessions, deploiementNuit: "depl_nuit", dossiersDeNuit: {} });

describe("le tableau de bord", () => {
  test("la projection suit le rythme des jours écoulés", () => {
    // 10 $ en 10 jours : 30 $ à la fin des 30 jours de novembre
    const tableau = tableauDeBord([lumen], mois(conversations("2026-11-05", 100, 0.1)), calmes, "2026-11-11T00:00:00Z");
    const [b] = tableau.boutiques;
    assert.equal(tableau.joursEcoules, 10);
    assert.equal(b?.depense, 1000);
    assert.equal(b?.projection, 3000);
    assert.equal(b?.coutParConversation, 10);
  });

  test("le coût par conversation, sur 7 jours contre les 7 d’avant", () => {
    const chat = [...conversations("2026-11-05", 30, 0.01), ...conversations("2026-11-12", 30, 0.015)];
    const [b] = tableauDeBord([lumen], mois(chat), calmes, "2026-11-15T00:00:00Z").boutiques;
    assert.equal(b?.evolution, 50);
  });

  test("une semaine trop maigre ne se compare pas", () => {
    const chat = [...conversations("2026-11-05", 5, 0.01), ...conversations("2026-11-12", 30, 0.015)];
    const [b] = tableauDeBord([lumen], mois(chat), calmes, "2026-11-15T00:00:00Z").boutiques;
    assert.equal(b?.evolution, null);
  });

  test("une réclamation en cours ne fausse pas le coût moyen d’une réclamation", () => {
    const sessions = [session(40, { boutique: "atelier-lumen" }), session(60, { boutique: "atelier-lumen" }), session(30, { boutique: "atelier-lumen" }, { status: "running" })];
    const [b] = tableauDeBord([lumen], mois([], sessions), calmes, "2026-12-01T00:00:00Z").boutiques;
    assert.equal(b?.reclamations, 3);
    assert.equal(b?.coutParReclamation, 50);
  });
});

describe("les alertes", () => {
  test("aucune alerte dans les seuils", () => {
    // 10 $ en 10 jours : projection 30 $, 60 % des 50 $ attendus
    const tableau = tableauDeBord([lumen], mois(conversations("2026-11-05", 100, 0.1)), calmes, "2026-11-11T00:00:00Z");
    assert.deepEqual(evaluerAlertes(tableau), []);
  });

  test("la projection passe 80 % de l’attendu, puis la dépense le dépasse", () => {
    // 15 $ en 10 jours : projection 45 $, 90 %
    const enRoute = tableauDeBord([lumen], mois(conversations("2026-11-05", 100, 0.15)), calmes, "2026-11-11T00:00:00Z");
    assert.deepEqual(evaluerAlertes(enRoute).map((alerte) => alerte.regle), ["projection"]);
    // 55 $ : au-delà des 50 $, une seule alerte de dépense
    const depassee = tableauDeBord([lumen], mois(conversations("2026-11-05", 100, 0.55)), calmes, "2026-11-11T00:00:00Z");
    assert.deepEqual(evaluerAlertes(depassee).map((alerte) => alerte.regle), ["depense"]);
    // 50 $ tout juste : l’attendu est atteint, pas dépassé
    const atteinte = tableauDeBord([lumen], mois(conversations("2026-11-05", 100, 0.5)), calmes, "2026-12-01T00:00:00Z");
    assert.deepEqual(evaluerAlertes(atteinte).map((alerte) => alerte.regle), ["projection"]);
  });

  test("le coût par conversation en hausse de plus de 25 % sur 7 jours", () => {
    const chat = [...conversations("2026-11-05", 30, 0.01), ...conversations("2026-11-12", 30, 0.012)];
    assert.deepEqual(evaluerAlertes(tableauDeBord([lumen], mois(chat), calmes, "2026-11-15T00:00:00Z")), []);
    const hausse = [...conversations("2026-11-05", 30, 0.01), ...conversations("2026-11-12", 30, 0.013, "b"), ...conversations("2026-11-13", 30, 0.02)];
    assert.deepEqual(evaluerAlertes(tableauDeBord([lumen], mois(hausse), calmes, "2026-11-15T00:00:00Z")).map((alerte) => alerte.regle), ["cout-conversation"]);
  });

  test("une nuit en échec, comptée comme npm run executions : une exécution sans session, des sessions arrêtées", () => {
    const nuits = compterNuits([sansErreur, sansSession, sansErreur, sansErreur], [nuit("idle", "end_turn"), nuit("idle", "budget_reached"), nuit("terminated", null)]);
    assert.deepEqual(nuits, { executions: 4, executionsEnEchec: 1, sessions: 3, sessionsEnEchec: 2 });
    const [alerte] = evaluerAlertes(tableauDeBord([lumen], mois([]), nuits, "2026-12-01T00:00:00Z"));
    assert.equal(alerte?.boutique, null);
    assert.equal(alerte?.message, "1 exécution(s) en échec sur 4, 2 session(s) en échec sur 3");
  });

  test("une nuit archivée après son travail n’est pas un échec ; archivée après un échec, si", () => {
    const archivee = "2026-11-20T09:00:00Z";
    const nuits = compterNuits([sansErreur, sansErreur], [nuit("terminated", "end_turn", archivee), nuit("terminated", "budget_reached", archivee)]);
    assert.deepEqual(nuits, { executions: 2, executionsEnEchec: 0, sessions: 2, sessionsEnEchec: 1 });
  });

  test("un message par boutique concernée, déposé et jamais envoyé", () => {
    const dossier = mkdtempSync(join(tmpdir(), "alertes-"));
    const tableau = tableauDeBord([lumen], mois(conversations("2026-11-05", 100, 0.55)), { ...calmes, sessionsEnEchec: 1 }, "2026-12-01T00:00:00Z");
    const envois = deposerAlertes(evaluerAlertes(tableau), "2026-11", { dossier, mention: "[Mois simulé] " });
    assert.deepEqual(readdirSync(join(dossier, "envois")).sort(), ["2026-11-alertes-atelier-lumen.eml", "2026-11-alertes-nuit.eml"]);
    const message = readFileSync(envois[0] ?? "", "utf8");
    assert.match(message, /^To: Exploitation Kalyo <exploitation@kalyo\.example>$/m);
    assert.match(message, /^Subject: =\?UTF-8\?B\?.+\?=$/m);
    assert.match(message, /- Dépense du mois : 55,00 \$, au-delà des 50,00 \$ attendus \(110 %\)/);
  });
});
