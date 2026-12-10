import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { InMemorySpanExporter, type ReadableSpan } from "@opentelemetry/sdk-trace";
import { lancerNuit } from "../src/deploiement.ts";
import { DEPLOIEMENT_FAUX, demarrerFausseApiNuit } from "../src/fausse-api-nuit.ts";
import { deposerJournee, dossiersDeLaJournee } from "../src/file-de-nuit.ts";
import { preparerRecapitulatif } from "../src/recapitulatif-du-matin.ts";
import { demarrerTraces, type Traces } from "../src/traces.ts";

// Les traces, dans un fichier à part : le fournisseur de traceurs s’enregistre
// une fois par processus. Les spans restent en mémoire au lieu de partir vers
// Jaeger
describe("les traces", () => {
  const exportateur = new InMemorySpanExporter();
  let traces: Traces;
  let api: Awaited<ReturnType<typeof demarrerFausseApiNuit>>;
  let spans: ReadableSpan[];
  let requetesDeLaNuit = 0;
  const span = (nom: string) => spans.find(({ name }) => name === nom) as ReadableSpan;

  before(async () => {
    api = await demarrerFausseApiNuit({
      evenements: [
        { type: "session.status_running" },
        { type: "agent.message", content: [{ type: "text", text: "Rien à instruire cette nuit." }] },
        { type: "session.status_idle", stop_reason: { type: "end_turn" } },
      ],
      recapitulatifs: Object.fromEntries(
        ["atelier-lumen", "bivouac-boreal", "thes-de-la-brume"].map((boutique) => [boutique, { resume: "1 dossier, 1 recevable.", tendances: [] }]),
      ),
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
    requetesDeLaNuit = api.requetes.length;
    // Puis le récapitulatif du 7 décembre, sur une file préparée sans trace
    const sansTrace = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0, openTelemetry: false });
    await deposerJournee(sansTrace, "memstore_faux_nuit", "2026-12-07");
    for (const { id } of dossiersDeLaJournee("2026-12-07")) {
      const decision = "Verdict : recevable\nMotif : colis abîmé\nMesure proposée : remboursement\n\n## Faits établis\n## Règles applicables\n## À vérifier par le conseiller\n";
      await sansTrace.beta.memoryStores.memories.create("memstore_faux_nuit", { path: `/instruites/2026-12-07/${id}.md`, content: decision });
    }
    await preparerRecapitulatif(client, "memstore_faux_nuit", "2026-12-07");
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
    const duSdk = spans.filter(({ name }) => name.startsWith("anthropic.") && span(name).parentSpanContext?.spanId === racine?.spanContext().spanId);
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
    for (const { name, attributes } of spans.filter(({ name }) => /^anthropic\.(deployments|sessions)\./.test(name))) {
      const attendu = name.startsWith("anthropic.sessions.") ? "sesn_faux_nuit_1" : undefined;
      assert.equal(attributes["gen_ai.conversation.id"], attendu, name);
    }
  });

  it("le récapitulatif : un span par boutique sous recapitulatif.preparer, et l’appel à Claude dessous", () => {
    const preparer = span("recapitulatif.preparer");
    assert.equal(preparer.parentSpanContext, undefined);
    assert.deepEqual(preparer.attributes, { "kalyo.journee": "2026-12-07" });
    const boutiques = spans.filter(({ name }) => name === "recapitulatif.boutique");
    assert.deepEqual(boutiques.map(({ attributes }) => attributes["kalyo.boutique"]), ["atelier-lumen", "bivouac-boreal", "thes-de-la-brume"]);
    for (const boutique of boutiques) {
      assert.equal(boutique.parentSpanContext?.spanId, preparer.spanContext().spanId);
      assert.equal(boutique.attributes["kalyo.verifie"], true);
      const appels = spans.filter(({ parentSpanContext }) => parentSpanContext?.spanId === boutique.spanContext().spanId);
      assert.deepEqual(
        appels.map(({ name, attributes }) => `${name} ${attributes["gen_ai.conversation.id"]}`),
        [`anthropic.messages.create recapitulatif-2026-12-07-${boutique.attributes["kalyo.boutique"]}`],
      );
    }
  });

  it("l’API reçoit le contexte de la trace (traceparent)", () => {
    const racine = spans.find(({ name }) => name === "nuit.lancer");
    const traceparents = api.requetes.slice(0, requetesDeLaNuit).map(({ entetes }) => String(entetes.traceparent ?? ""));
    assert.ok(traceparents.length > 0);
    for (const traceparent of traceparents) assert.match(traceparent, new RegExp(`^00-${racine?.spanContext().traceId}-[0-9a-f]{16}-01$`));
  });
});
