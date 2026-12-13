import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

// Une fausse API Rate Limits, servie en local, pour npm run production --
// limites --simulation : l’API Admin demande une organisation, et celle de la
// formation est individuelle. Elle rend, aux formes de l’API, l’espace de
// production (GET /v1/organizations/workspaces/{id}) et ses limites de débit
// (GET …/rate_limits?include_inherited=true) : les valeurs réglées dans la
// Console pour l’espace iris-production. Le SDK y pointe par baseURL, avec une
// clé factice : rien ne part chez Anthropic.

export const ESPACE_SIMULE = { id: "wrkspc_simulation_production", name: "iris-production" };

type Limite = [type: string, valeur: number, organisation: number, propre: boolean];

// Par groupe de modèles : les limites propres à l’espace, et celles qu’il
// hérite de l’organisation
export const LIMITES_SIMULEES: { models: string[]; limits: Limite[] }[] = [
  {
    models: ["claude-opus-5-5"],
    limits: [
      ["requests_per_minute", 50, 13_000, true],
      ["input_tokens_per_minute_cache_aware", 200_000, 10_000_000, true],
      ["output_tokens_per_minute", 40_000, 2_000_000, true],
    ],
  },
  {
    models: ["claude-haiku-5-5"],
    limits: [
      ["requests_per_minute", 100, 13_000, true],
      ["input_tokens_per_minute_cache_aware", 200_000, 10_000_000, true],
      ["output_tokens_per_minute", 20_000, 2_000_000, true],
    ],
  },
];

export async function demarrerFausseApiLimites(limites = LIMITES_SIMULEES) {
  const serveur = createServer((req, res) => {
    const adresse = new URL(req.url ?? "/", "http://fausse-api");
    const repondre = (valeur: unknown, statut = 200) => {
      res.writeHead(statut, { "content-type": "application/json" });
      res.end(JSON.stringify(valeur));
    };
    if (req.method !== "GET") return repondre({ type: "error", error: { type: "invalid_request_error", message: "lecture seule" } }, 405);

    const chemin = adresse.pathname.match(/^\/v1\/organizations\/workspaces\/([^/]+)(\/rate_limits)?$/);
    if (!chemin || chemin[1] !== ESPACE_SIMULE.id) return repondre({ type: "error", error: { type: "not_found_error", message: adresse.pathname } }, 404);
    if (!chemin[2]) return repondre({ type: "workspace", ...ESPACE_SIMULE, archived_at: null, created_at: "2026-12-12T09:00:00Z", display_color: "#6C5BB9" });

    const heritees = adresse.searchParams.get("include_inherited") === "true";
    const data = limites.map(({ models, limits }, i) => ({
      type: "workspace_rate_limit",
      workspace_id: ESPACE_SIMULE.id,
      rate_limit_id: `rl_simulation_${i + 1}`,
      group: { type: "model_group", id: `groupe_simulation_${i + 1}` },
      models,
      limits: limits
        .filter(([, , , propre]) => propre || heritees)
        .map(([type, valeur, organisation, propre]) => ({ type, value: propre ? valeur : organisation, org_limit: organisation, source: { type: propre ? "workspace" : "organization" } })),
    }));
    repondre({ data, has_more: false, first_id: null, last_id: null });
  });

  await new Promise<void>((pret) => serveur.listen(0, "127.0.0.1", pret));
  return {
    url: `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`,
    fermer: () => new Promise<void>((fin) => serveur.close(() => fin())),
  };
}
