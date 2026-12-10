import { type Attributes, context, propagation, type Span, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { CompositePropagator, W3CBaggagePropagator, W3CTraceContextPropagator } from "@opentelemetry/core";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, SimpleSpanProcessor, type SpanExporter, TracerProvider } from "@opentelemetry/sdk-trace";

// Les traces OpenTelemetry d’Iris. Le SDK d’Anthropic émet un span par
// requête dans le fournisseur de traceurs enregistré ici ; nos spans à nous
// entourent le travail, et ceux du SDK s’y rangent comme enfants.
// Contenu par défaut : métadonnées seulement, ni prompt ni réponse.

export interface Traces {
  fournisseur?: TracerProvider;
  // Envoie les derniers spans, puis ferme l’export
  arreter: () => Promise<void>;
}

// Sans OTEL_EXPORTER_OTLP_ENDPOINT (Jaeger en local : http://localhost:4318),
// rien n’est tracé. Un exportateur donné remplace l’export OTLP (tests)
export function demarrerTraces(service: string, exportateur?: SpanExporter): Traces {
  if (!exportateur && !process.env.OTEL_EXPORTER_OTLP_ENDPOINT) return { arreter: async () => {} };
  // L’exportateur OTLP/HTTP lit l’adresse dans OTEL_EXPORTER_OTLP_ENDPOINT
  const processeur = exportateur
    ? new SimpleSpanProcessor({ exporter: exportateur })
    : new BatchSpanProcessor({ exporter: new OTLPTraceExporter() });
  const fournisseur = new TracerProvider({
    resource: resourceFromAttributes({ "service.name": service }),
    spanProcessors: [processeur],
  });
  // Le gestionnaire de contexte range les spans du SDK sous le span actif ; le
  // propagateur envoie le contexte de trace à l’API (en-tête traceparent)
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new CompositePropagator({ propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()] }));
  trace.setGlobalTracerProvider(fournisseur);
  return {
    fournisseur,
    // Un export qui échoue (Jaeger arrêté) ne fait pas échouer la commande :
    // une ligne le dit, et le travail est fait
    arreter: async () => {
      try {
        await fournisseur.forceFlush();
        await fournisseur.shutdown();
      } catch (erreur) {
        const cause = Array.isArray(erreur) ? erreur[0] : erreur;
        console.error(`Traces non envoyées à ${process.env.OTEL_EXPORTER_OTLP_ENDPOINT} : ${(cause as Error).message}`);
      }
    },
  };
}

// Un span à nous autour d’un travail : actif pendant tout le travail, en
// erreur si le travail échoue
export function dansUnSpan<T>(nom: string, attributs: Attributes, travail: (span: Span) => Promise<T>): Promise<T> {
  return trace.getTracer("iris-kalyo").startActiveSpan(nom, { attributes: attributs }, async (span) => {
    try {
      return await travail(span);
    } catch (erreur) {
      span.recordException(erreur as Error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: (erreur as Error).message });
      throw erreur;
    } finally {
      span.end();
    }
  });
}
