import type Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsSessionEvent } from "@anthropic-ai/sdk/resources/beta/sessions/events";
import type { BetaManagedAgentsSession } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";
import { listerFile } from "./file-de-nuit.ts";
import { dollars, resultatDuRun } from "./suivi-session.ts";

// Ce qu’ont donné les nuits : chaque session relue dans ses événements, le
// taux d’erreur des exécutions et des sessions, et les dossiers restés sans
// décision.

export interface BilanSession {
  session: string;
  statut: BetaManagedAgentsSession["status"];
  // La raison du dernier repos : end_turn, budget_reached, retries_exhausted…
  raison: string | null;
  runs: { nom: string; resultat: string }[];
  filsEnEchec: string[];
  // Le coût de la session, en cents, au prix public
  cout: number | null;
  enEchec: boolean;
  // Archivée : une session archivée est terminated, elle aussi
  archivee: boolean;
}

// Un fil a échoué quand son dernier repos dit que son tour n’a pas abouti
const ECHECS_DE_FIL = new Set(["retries_exhausted", "refusal"]);

export function bilanSession(session: BetaManagedAgentsSession, evenements: BetaManagedAgentsSessionEvent[]): BilanSession {
  let raison: string | null = null;
  const runs = new Map<string, { nom: string; resultat: string }>();
  const dernierRepos = new Map<string, { agent: string; raison: string }>();
  for (const evenement of evenements) {
    if (evenement.type === "session.status_idle") raison = evenement.stop_reason.type;
    if (evenement.type === "workflow_run.created") runs.set(evenement.workflow_run_id, { nom: evenement.name, resultat: "ouvert" });
    if (evenement.type === "workflow_run.status_ended") {
      const run = runs.get(evenement.workflow_run_id);
      if (run) run.resultat = resultatDuRun(evenement.result);
    }
    if (evenement.type === "session.thread_status_idle") {
      dernierRepos.set(evenement.session_thread_id, { agent: evenement.agent_name, raison: evenement.stop_reason.type });
    }
  }
  const filsEnEchec = [...dernierRepos]
    .filter(([, { raison: raisonDuFil }]) => ECHECS_DE_FIL.has(raisonDuFil))
    .map(([fil, { agent, raison: raisonDuFil }]) => `${agent} (${fil}) : ${raisonDuFil}`);
  // Une session en cours n’a pas encore échoué ; une session terminée, ou au
  // repos pour une autre raison que la fin de son travail, si
  const enEchec = session.status === "terminated" || (session.status === "idle" && raison !== "end_turn");
  const cout = session.usage.list_cost ? Number(session.usage.list_cost.amount) : null;
  return { session: session.id, statut: session.status, raison, runs: [...runs.values()], filsEnEchec, cout, enEchec, archivee: Boolean(session.archived_at) };
}

const STATUTS: Record<string, string> = { idle: "au repos", running: "en cours", rescheduling: "en reprise", terminated: "terminée" };

// Une session en une ligne : son état, ses runs, ses fils en échec, son coût
export function decrireBilan({ statut, raison, runs, filsEnEchec, cout }: BilanSession): string {
  return [
    `${STATUTS[statut] ?? statut}${statut === "idle" && raison ? ` (${raison})` : ""}`,
    ...runs.map(({ nom, resultat }) => `run « ${nom} » ${resultat}`),
    `${filsEnEchec.length} fil${filsEnEchec.length > 1 ? "s" : ""} en échec`,
    cout === null ? "coût inconnu" : dollars(cout),
  ].join(" · ");
}

// « 1 sur 3 (33 %) »
export const taux = (enEchec: number, total: number) =>
  total === 0 ? "aucune" : `${enEchec} sur ${total} (${Math.round((100 * enEchec) / total)} %)`;

// Relit la session d’une exécution : l’objet, puis ses événements
export async function relireSession(client: Anthropic, id: string): Promise<BilanSession> {
  const session = await client.beta.sessions.retrieve(id);
  const evenements: BetaManagedAgentsSessionEvent[] = [];
  for await (const evenement of client.beta.sessions.events.list(id)) evenements.push(evenement);
  return bilanSession(session, evenements);
}

// Par journée déposée, les dossiers et ceux restés sans décision
export async function couvertureParJournee(client: Anthropic, store: string) {
  const instruites = await listerFile(client, store, "/instruites/");
  const journees = new Map<string, { dossiers: number; nonCouverts: string[] }>();
  for (const path of [...(await listerFile(client, store, "/a-instruire/")).keys()].sort()) {
    const [, , journee = "", fichier = ""] = path.split("/");
    const ligne = journees.get(journee) ?? { dossiers: 0, nonCouverts: [] };
    ligne.dossiers += 1;
    if (!instruites.has(`/instruites/${journee}/${fichier}`)) ligne.nonCouverts.push(fichier.replace(/\.md$/, ""));
    journees.set(journee, ligne);
  }
  return journees;
}
