import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Simulation } from "./simulation-facturation.ts";

// Une fausse API, servie en local, pour le mois de facturation simulé : la
// liste des sessions (GET /v1/sessions, filtrée par date de création), une
// session et ses événements, les exécutions du déploiement de nuit (GET
// /v1/deployment_runs : une par nuit, chacune avec sa session) et le
// coût de l’espace de travail (GET /v1/organizations/analytics/cost), aux
// formes que rend l’API et que lit le SDK. Le coût de l’espace est la somme
// de tout ce que le mois a consommé : le chat, et toutes les sessions, banc
// d’essai et essais compris. Le SDK y pointe par baseURL, avec une clé
// factice : rien ne part chez Anthropic.

export async function demarrerFausseApiFacturation(simulation: Simulation, coutChat: number, requetesChat = 0) {
  const coutSessions = simulation.sessions.reduce((total, session) => total + Number(session.usage.list_cost?.amount ?? 0), 0);
  // En cents, chaîne à six décimales, comme l’API : « 41280.000000 »
  const coutEspace = (coutChat * 100 + coutSessions).toFixed(6);

  const serveur = createServer((req, res) => {
    const adresse = new URL(req.url ?? "/", "http://fausse-api");
    const parametres = adresse.searchParams;
    const repondre = (valeur: unknown, statut = 200) => {
      res.writeHead(statut, { "content-type": "application/json" });
      res.end(JSON.stringify(valeur));
    };
    if (req.method !== "GET") return repondre({ type: "error", error: { type: "invalid_request_error", message: "lecture seule" } }, 405);

    if (adresse.pathname === "/v1/sessions") {
      const depuis = parametres.get("created_at[gte]") ?? "";
      const avant = parametres.get("created_at[lt]") ?? "9999";
      const data = simulation.sessions.filter((session) => session.created_at >= depuis && session.created_at < avant);
      return repondre({ data, next_page: null, prev_page: null });
    }

    // Les exécutions de nuit : une par session du déploiement, à la même heure
    if (adresse.pathname === "/v1/deployment_runs") {
      const depuis = parametres.get("created_at[gte]") ?? "";
      const avant = parametres.get("created_at[lt]") ?? "9999";
      const data = simulation.sessions
        .filter((session) => session.deployment_id && session.deployment_id === parametres.get("deployment_id"))
        .filter((session) => session.created_at >= depuis && session.created_at < avant)
        .map((session) => ({
          type: "deployment_run",
          id: session.id.replace("sesn_", "drun_"),
          deployment_id: session.deployment_id,
          agent: { type: "agent", id: "agent_simulation_nuit", version: 1 },
          created_at: session.created_at,
          error: null,
          session_id: session.id,
          trigger_context: { type: "schedule", scheduled_at: session.created_at },
        }));
      return repondre({ data, next_page: null });
    }

    // Une session, puis ses événements : une session au repos a fini son
    // travail (end_turn) ; une session terminée s’est arrêtée sur une erreur
    const surSession = adresse.pathname.match(/^\/v1\/sessions\/([^/]+)(\/events)?$/);
    const session = surSession && simulation.sessions.find(({ id }) => id === surSession[1]);
    if (surSession && !session) return repondre({ type: "error", error: { type: "not_found_error", message: surSession[1] } }, 404);
    if (session && !surSession?.[2]) return repondre(session);
    if (session) {
      const fin =
        session.status === "terminated"
          ? { type: "session.status_terminated", id: `sevt_${session.id}`, processed_at: session.updated_at }
          : { type: "session.status_idle", id: `sevt_${session.id}`, processed_at: session.updated_at, stop_reason: { type: "end_turn" } };
      return repondre({ data: session.status === "running" ? [] : [fin], next_page: null });
    }

    if (adresse.pathname === "/v1/organizations/analytics/cost") {
      const espaces = [...parametres.getAll("workspace_ids[]"), ...parametres.getAll("workspace_ids")];
      const debut = parametres.get("starting_at") ?? "";
      const fin = parametres.get("ending_at") ?? "";
      const couvre = debut <= `${simulation.mois}-01T00:00:00Z` && fin > `${simulation.mois}-01T00:00:00Z`;
      const data =
        couvre && (espaces.length === 0 || espaces.includes(simulation.espace))
          ? [{ starting_at: debut, ending_at: fin, group: { workspace_id: null }, cost: { amount: coutEspace, list_amount: coutEspace, currency: "USD", requests: requetesChat + simulation.sessions.length } }]
          : [];
      return repondre({ data, has_more: false, next_page: null, data_refreshed_at: "2026-12-01T06:00:00Z" });
    }
    repondre({ type: "error", error: { type: "not_found_error", message: adresse.pathname } }, 404);
  });

  await new Promise<void>((pret) => serveur.listen(0, "127.0.0.1", pret));
  return {
    url: `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`,
    fermer: () => new Promise<void>((fin) => serveur.close(() => fin())),
  };
}
