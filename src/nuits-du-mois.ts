import type Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsDeploymentRun } from "@anthropic-ai/sdk/resources/beta/deployment-runs";
import type { Fenetre } from "./facture.ts";
import { type BilanSession, relireSession } from "./suivi-executions.ts";

// Les nuits d’un mois, comptées comme npm run executions : les exécutions du
// déploiement de nuit, dont celles qui n’ont pas pu créer leur session, puis
// chaque session relue dans ses événements (bilanSession). Des lectures :
// aucune ne coûte.

export interface Nuits {
  executions: number;
  // Une exécution en échec n’a pas créé de session : elle porte une erreur
  executionsEnEchec: number;
  sessions: number;
  sessionsEnEchec: number;
}

// Une session en échec au sens de bilanSession : terminée, ou au repos pour
// une autre raison que la fin de son travail (budget_reached…). Sauf une
// session archivée après avoir fini son travail : archiver la termine, sans
// échec
export const sessionEnEchec = (bilan: BilanSession) =>
  bilan.enEchec && !(bilan.archivee && bilan.raison === "end_turn");

export function compterNuits(executions: Pick<BetaManagedAgentsDeploymentRun, "error">[], bilans: BilanSession[]): Nuits {
  // Une session encore en cours n’a pas fini : elle ne compte pas encore
  const finies = bilans.filter(({ statut }) => statut !== "running" && statut !== "rescheduling");
  return {
    executions: executions.length,
    executionsEnEchec: executions.filter(({ error }) => error).length,
    sessions: finies.length,
    sessionsEnEchec: finies.filter(sessionEnEchec).length,
  };
}

export async function lireNuits(client: Anthropic, deploiement: string, { debut, fin }: Fenetre): Promise<Nuits> {
  const executions: BetaManagedAgentsDeploymentRun[] = [];
  const filtre = { deployment_id: deploiement, "created_at[gte]": debut, "created_at[lt]": fin };
  for await (const execution of client.beta.deploymentRuns.list(filtre)) executions.push(execution);
  const bilans: BilanSession[] = [];
  for (const { session_id } of executions) if (session_id) bilans.push(await relireSession(client, session_id));
  return compterNuits(executions, bilans);
}
