import type Anthropic from "@anthropic-ai/sdk";
import type { BetaWebhookEvent } from "@anthropic-ai/sdk/resources/beta/webhooks";
import type { BetaManagedAgentsSessionEvent } from "@anthropic-ai/sdk/resources/beta/sessions/events";
import type { BetaManagedAgentsSession } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";
import { raisonDeLaPause } from "./deploiement.ts";

// Ce que le récepteur de webhooks fait de chaque événement d’Anthropic. Un
// événement ne porte que le type et l’ID de l’objet : on relit l’objet, et
// c’est lui qui dit où on en est, quel que soit l’ordre d’arrivée.

export interface OptionsWebhooks {
  // L’ID du déploiement de nuit : ses sessions sont celles qu’on suit
  deploiement: string;
  // Une exécution en échec, un déploiement en pause : quelqu’un doit le savoir
  alerter?: (message: string) => void;
  // La nuit a fini son travail : sa session est au repos, sans run ouvert
  surNuitTerminee?: (session: BetaManagedAgentsSession) => Promise<void> | void;
}

// La nuit est finie quand la session est au repos (end_turn) et qu’aucun run
// de workflow n’est encore ouvert : un repos pendant un run n’est pas la fin
export function nuitTerminee(evenements: BetaManagedAgentsSessionEvent[]): boolean {
  const ouverts = new Set<string>();
  let dernier: BetaManagedAgentsSessionEvent | undefined;
  for (const evenement of evenements) {
    if (evenement.type === "workflow_run.created") ouverts.add(evenement.workflow_run_id);
    if (evenement.type === "workflow_run.status_ended") ouverts.delete(evenement.workflow_run_id);
    if (evenement.type.startsWith("session.status_")) dernier = evenement;
  }
  return dernier?.type === "session.status_idle" && dernier.stop_reason.type === "end_turn" && ouverts.size === 0;
}

// Traite un événement et rend la ligne du journal qui le résume
export async function traiterEvenement(client: Anthropic, evenement: BetaWebhookEvent, options: OptionsWebhooks): Promise<string> {
  const { alerter = () => {}, surNuitTerminee = () => {} } = options;
  const { type, id } = evenement.data;
  const ligne = (texte: string) => `${type} ${id} : ${texte}`;
  switch (type) {
    // Les événements deployment_run ne partent que pour les exécutions
    // planifiées : une exécution lancée à la main n’en envoie pas
    case "deployment_run.succeeded": {
      const execution = await client.beta.deploymentRuns.retrieve(id);
      return ligne(`session ${execution.session_id}`);
    }
    case "deployment_run.failed": {
      const execution = await client.beta.deploymentRuns.retrieve(id);
      const message = `exécution ${id} en échec : ${execution.error?.type ?? "erreur inconnue"}`;
      alerter(message);
      return ligne(`alerte, ${message}`);
    }
    case "deployment.paused": {
      const deploiement = await client.beta.deployments.retrieve(id);
      const message = `${deploiement.name} en pause : ${raisonDeLaPause(deploiement) ?? "raison inconnue"}`;
      alerter(message);
      return ligne(`alerte, ${message}`);
    }
    case "session.status_idled": {
      const session = await client.beta.sessions.retrieve(id);
      if (session.deployment_id !== options.deploiement) return ligne("hors du traitement de nuit, ignorée");
      const evenements: BetaManagedAgentsSessionEvent[] = [];
      for await (const unEvenement of client.beta.sessions.events.list(id)) evenements.push(unEvenement);
      if (!nuitTerminee(evenements)) return ligne("au repos, travail en cours");
      await surNuitTerminee(session);
      return ligne("nuit terminée");
    }
    default:
      return ligne("ignoré");
  }
}
