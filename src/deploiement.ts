import type Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsDeploymentRun } from "@anthropic-ai/sdk/resources/beta/deployment-runs";
import type { BetaManagedAgentsDeployment } from "@anthropic-ai/sdk/resources/beta/deployments";
import { type Ligne, dollars, suivreSession } from "./suivi-session.ts";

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

// Lance une exécution hors planning, puis suit sa session : elle tourne déjà
// quand deployments.run rend la main, le suivi commence donc par son
// historique (reprise)
export async function lancerNuit(client: Anthropic, deploiement: string, surLigne: (ligne: Ligne) => void = () => {}) {
  const execution = await client.beta.deployments.run(deploiement);
  if (!execution.session_id) throw new Error(`L’exécution ${execution.id} n’a pas créé de session : ${execution.error?.type ?? "raison inconnue"}`);
  const { budget } = await client.beta.deployments.retrieve(deploiement);
  const plafond = budget ? Number(budget.max_list_cost.amount) : 0;
  const fin = await suivreSession(client, { session: execution.session_id, budget: plafond, reprise: true, surLigne });
  const session = await client.beta.sessions.retrieve(execution.session_id);
  return { execution, session, ...fin };
}
