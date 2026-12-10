import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { InMemorySpanExporter, type ReadableSpan } from "@opentelemetry/sdk-trace";
import { lancerNuit } from "../src/deploiement.ts";
import { DEPLOIEMENT_FAUX, demarrerFausseApiNuit } from "../src/fausse-api-nuit.ts";
import { demarrerTraces, type Traces } from "../src/traces.ts";

// Les traces, dans un fichier à part : le fournisseur de traceurs s’enregistre
// une fois par processus. Les spans restent en mémoire au lieu de partir vers
// Jaeger
describe("les traces", () => {
  const exportateur = new InMemorySpanExporter();
  let traces: Traces;
  let api: Awaited<ReturnType<typeof demarrerFausseApiNuit>>;
  let spans: ReadableSpan[];

  before(async () => {
    api = await demarrerFausseApiNuit({
      evenements: [
        { type: "session.status_running" },
        { type: "agent.message", content: [{ type: "text", text: "Rien à instruire cette nuit." }] },
        { type: "session.status_idle", stop_reason: { type: "end_turn" } },
      ],
    });
  });
  after(() => api.fermer());

  it("sans OTEL_EXPORTER_OTLP_ENDPOINT, rien n’est tracé", () => {
    const avant = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    assert.equal(demarrerTraces("iris-nuit").fournisseur, undefined);
    if (avant !== undefined) process.env.OTEL_EXPORTER_OTLP_ENDPOINT = avant;
  });

  it("nuit.lancer porte le déploiement, l’exécution et la session", async () => {
    traces = demarrerTraces("iris-nuit", exportateur);
    // Le client se crée après l’enregistrement du fournisseur
    const client = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 });
    await lancerNuit(client, DEPLOIEMENT_FAUX);
    // L’arrêt vide l’exportateur en mémoire : on lit les spans avant
    await traces.fournisseur?.forceFlush();
    spans = exportateur.getFinishedSpans();
    await traces.arreter();
    const racine = spans.find(({ name }) => name === "nuit.lancer");
    assert.ok(racine);
    assert.equal(racine.parentSpanContext, undefined);
    assert.deepEqual(racine.attributes, { "kalyo.deploiement": DEPLOIEMENT_FAUX, "kalyo.execution": "drun_faux_1", "kalyo.session": "sesn_faux_nuit_1" });
  });

  it("les spans du SDK sont enfants de nuit.lancer, dans la même trace", () => {
    const racine = spans.find(({ name }) => name === "nuit.lancer");
    const duSdk = spans.filter(({ name }) => name.startsWith("anthropic."));
    assert.deepEqual(
      [...new Set(duSdk.map(({ name }) => name))].sort(),
      [
        "anthropic.deployments.retrieve",
        "anthropic.deployments.run",
        "anthropic.sessions.events.list",
        "anthropic.sessions.events.stream",
        "anthropic.sessions.retrieve",
        "anthropic.sessions.threads.list",
      ],
    );
    for (const span of duSdk) {
      assert.equal(span.parentSpanContext?.spanId, racine?.spanContext().spanId, span.name);
      assert.equal(span.spanContext().traceId, racine?.spanContext().traceId, span.name);
    }
  });

  it("les appels sur la session portent son ID comme ID de conversation, les autres non", () => {
    for (const span of spans.filter(({ name }) => name.startsWith("anthropic."))) {
      const attendu = span.name.startsWith("anthropic.sessions.") ? "sesn_faux_nuit_1" : undefined;
      assert.equal(span.attributes["gen_ai.conversation.id"], attendu, span.name);
    }
  });

  it("l’API reçoit le contexte de la trace (traceparent)", () => {
    const racine = spans.find(({ name }) => name === "nuit.lancer");
    const traceparents = api.requetes.map(({ entetes }) => String(entetes.traceparent ?? ""));
    assert.ok(traceparents.length > 0);
    for (const traceparent of traceparents) assert.match(traceparent, new RegExp(`^00-${racine?.spanContext().traceId}-[0-9a-f]{16}-01$`));
  });
});
