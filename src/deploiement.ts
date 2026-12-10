import type Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsDeploymentRun } from "@anthropic-ai/sdk/resources/beta/deployment-runs";
import type { BetaManagedAgentsDeployment } from "@anthropic-ai/sdk/resources/beta/deployments";
import type { BetaManagedAgentsSessionThread } from "@anthropic-ai/sdk/resources/beta/sessions/threads/threads";
import { calculerCout } from "./cout.ts";
import { type Ligne, dollars, suivreSession } from "./suivi-session.ts";
import { dansUnSpan } from "./traces.ts";

// Le déploiement de nuit (deployments/nuit.md) : son état, ses exécutions, et
// une exécution lancée à la main, suivie jusqu’au repos de sa session

export const dateAParis = (iso: string) =>
  new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "full", timeStyle: "short" });

// Pourquoi le déploiement est en pause : une pause demandée, ou une erreur qui
// empêche toute exécution (un environnement archivé, un agent supprimé)
export function raisonDeLaPause({ paused_reason: raison }: BetaManagedAgentsDeployment): string | undefined {
  if (!raison) return undefined;
  return raison.type === "manual" ? "mise en pause à la main" : `erreur ${raison.error.type}`;
}

// L’état du déploiement, ligne par ligne : son statut, sa planification, les
// prochaines exécutions à l’heure de Paris, la dernière, et son plafond
export function decrireDeploiement(deploiement: BetaManagedAgentsDeployment): string[] {
  const pause = raisonDeLaPause(deploiement);
  const lignes = [`${deploiement.name} (${deploiement.id}) : ${deploiement.status === "active" ? "actif" : `en pause, ${pause}`}`];
  const { schedule: planification, budget } = deploiement;
  if (planification) {
    lignes.push(`Planification : ${planification.expression} (${planification.timezone})`);
    const prochaines = deploiement.status === "active" ? (planification.upcoming_runs_at ?? []) : [];
    lignes.push(prochaines.length ? "Prochaines exécutions :" : "Prochaines exécutions : aucune tant qu’il est en pause");
    for (const date of prochaines.slice(0, 3)) lignes.push(`  ${dateAParis(date)}`);
    lignes.push(`Dernière exécution planifiée : ${planification.last_run_at ? dateAParis(planification.last_run_at) : "aucune"}`);
  }
  if (budget) lignes.push(`Plafond par exécution : ${dollars(Number(budget.max_list_cost.amount))}`);
  return lignes;
}

// Une exécution en une ligne : sa date, ce qui l’a déclenchée, sa session ou
// son erreur
export function decrireExecution(execution: BetaManagedAgentsDeploymentRun): string {
  const declenchement = execution.trigger_context.type === "schedule" ? "planifiée" : "manuelle";
  const issue = execution.error ? `en échec : ${execution.error.type}` : `session ${execution.session_id}`;
  return `${dateAParis(execution.created_at)} · ${declenchement} · ${issue}`;
}

// Le coût d’une session par modèle, fil par fil, au prix public. Le coût que
// l’API donne à chaque fil est arrondi au cent : on le recalcule depuis ses
// jetons. Un fil compte ses écritures en cache par durée de vie, sans total
export function coutParModele(fils: BetaManagedAgentsSessionThread[]) {
  const parModele = new Map<string, { fils: number; dollars: number }>();
  for (const { agent, usage } of fils) {
    if (!usage) continue;
    const modele = typeof agent.model === "string" ? agent.model : agent.model.id;
    const ecriture5m = usage.cache_creation?.ephemeral_5m_input_tokens ?? 0;
    const ecriture1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    const cout = calculerCout(modele, {
      input_tokens: usage.input_tokens ?? 0,
      output_tokens: usage.output_tokens ?? 0,
      cache_read_input_tokens: usage.cache_read_input_tokens ?? 0,
      cache_creation_input_tokens: ecriture5m + ecriture1h,
      cache_creation: { ephemeral_5m_input_tokens: ecriture5m, ephemeral_1h_input_tokens: ecriture1h },
    });
    const total = parModele.get(modele) ?? { fils: 0, dollars: 0 };
    parModele.set(modele, { fils: total.fils + 1, dollars: total.dollars + cout });
  }
  return parModele;
}

// Lance une exécution hors planning, puis suit sa session : elle tourne déjà
// quand deployments.run rend la main, le suivi commence donc par son
// historique (reprise). Tout se trace sous un span nuit.lancer, et les appels
// sur la session portent son ID comme ID de conversation
export function lancerNuit(client: Anthropic, deploiement: string, surLigne: (ligne: Ligne) => void = () => {}) {
  return dansUnSpan("nuit.lancer", { "kalyo.deploiement": deploiement }, async (span) => {
    const execution = await client.beta.deployments.run(deploiement);
    span.setAttribute("kalyo.execution", execution.id);
    if (!execution.session_id) throw new Error(`L’exécution ${execution.id} n’a pas créé de session : ${execution.error?.type ?? "raison inconnue"}`);
    const id = execution.session_id;
    span.setAttribute("kalyo.session", id);
    const conversation = { openTelemetry: { conversationId: id } };
    const { budget } = await client.beta.deployments.retrieve(deploiement);
    const plafond = budget ? Number(budget.max_list_cost.amount) : 0;
    const fin = await suivreSession(client, { session: id, budget: plafond, reprise: true, surLigne, conversation: id });
    const session = await client.beta.sessions.retrieve(id, {}, conversation);
    const fils: BetaManagedAgentsSessionThread[] = [];
    for await (const fil of client.beta.sessions.threads.list(id, {}, conversation)) fils.push(fil);
    return { execution, session, fils, ...fin };
  });
}
