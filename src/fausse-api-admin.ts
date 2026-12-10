import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { RequeteAgents } from "./fausse-api-agents.ts";

// Une fausse Admin API, servie en local : l’organisation, ses membres, ses
// invitations, ses espaces et leurs membres, ses clés et ses comptes de
// service, aux formes que rend l’API et que lit le SDK. Les listes paginées
// par ID (has_more, first_id, last_id, après after_id) et celle des comptes de
// service par curseur (next_page, page) : le SDK suit les pages tout seul. Le
// SDK y pointe par baseURL, avec une clé factice : rien ne part chez
// Anthropic.

export interface ScenarioAdmin {
  organisation?: { id: string; name: string };
  membres?: Record<string, unknown>[];
  invitations?: Record<string, unknown>[];
  espaces?: Record<string, unknown>[];
  // Les membres de chaque espace, par ID d’espace
  membresDesEspaces?: Record<string, Record<string, unknown>[]>;
  cles?: Record<string, unknown>[];
  // Les comptes de service ; refuser : la réponse de l’API à une clé Admin
  // sur ces points d’accès, qui n’acceptent qu’un jeton OAuth org:admin (le
  // statut 403 et le type permission_error sont supposés : la documentation
  // ne les donne pas)
  comptesDeService?: Record<string, unknown>[] | "refuser";
  // Le nombre d’éléments par page, pour voir le SDK suivre les pages
  parPage?: number;
}

export async function demarrerFausseApiAdmin(scenario: ScenarioAdmin = {}) {
  const requetes: RequeteAgents[] = [];
  const parPage = scenario.parPage ?? 20;

  const serveur = createServer(async (req, res) => {
    let texte = "";
    for await (const morceau of req) texte += morceau;
    const methode = req.method ?? "GET";
    const adresse = new URL(req.url ?? "/", "http://fausse-api");
    const chemin = adresse.pathname;
    const parametres = Object.fromEntries(adresse.searchParams);
    requetes.push({ methode, chemin, parametres, corps: texte ? JSON.parse(texte) : {}, entetes: req.headers });
    const repondre = (valeur: unknown, statut = 200) => {
      res.writeHead(statut, { "content-type": "application/json" });
      res.end(JSON.stringify(valeur));
    };
    // Une page d’une liste paginée par ID : celle qui suit after_id
    const taille = Math.min(parPage, Number(parametres.limit ?? parPage));
    const page = (liste: Record<string, unknown>[] = []) => {
      const debut = parametres.after_id ? liste.findIndex(({ id }) => id === parametres.after_id) + 1 : 0;
      const data = liste.slice(debut, debut + taille);
      return repondre({ data, has_more: debut + data.length < liste.length, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null });
    };
    // Une page d’une liste par curseur : le curseur est le rang du premier
    const pageCurseur = (liste: Record<string, unknown>[]) => {
      const debut = Number(parametres.page ?? 0);
      const data = liste.slice(debut, debut + parPage);
      return repondre({ data, next_page: debut + data.length < liste.length ? String(debut + data.length) : null });
    };

    // L’audit ne lit rien d’autre : tout autre appel est une erreur
    if (methode !== "GET") return repondre({ type: "error", error: { type: "invalid_request_error", message: `${methode} ${chemin} : la fausse Admin API ne fait que lire` } }, 405);
    if (chemin === "/v1/organizations/me") return repondre({ type: "organization", ...(scenario.organisation ?? { id: "org_fausse", name: "Kalyo" }) });
    if (chemin === "/v1/organizations/users") return page(scenario.membres);
    if (chemin === "/v1/organizations/invites") return page(scenario.invitations);
    if (chemin === "/v1/organizations/workspaces") return page(scenario.espaces);
    const membresEspace = chemin.match(/^\/v1\/organizations\/workspaces\/([^/]+)\/members$/);
    if (membresEspace?.[1]) return page(scenario.membresDesEspaces?.[membresEspace[1]] ?? []);
    if (chemin === "/v1/organizations/api_keys") return page(scenario.cles);
    if (chemin === "/v1/organizations/service_accounts") {
      if (scenario.comptesDeService === "refuser") {
        return repondre({ type: "error", error: { type: "permission_error", message: "This endpoint requires an OAuth access token with the org:admin scope." } }, 403);
      }
      return pageCurseur(scenario.comptesDeService ?? []);
    }
    repondre({ type: "error", error: { type: "not_found_error", message: `${methode} ${chemin}` } }, 404);
  });

  await new Promise<void>((pret) => serveur.listen(0, "127.0.0.1", pret));
  return {
    url: `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`,
    requetes,
    fermer: () => new Promise<void>((fin) => serveur.close(() => fin())),
  };
}
