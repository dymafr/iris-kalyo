import { createHash } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { EvenementFaux, RequeteAgents } from "./fausse-api-agents.ts";

// Une fausse API pour le traitement de nuit, servie en local : un store de
// mémoire (la file de nuit), un déploiement, ses exécutions et leurs
// sessions. Une exécution crée une session qui tourne déjà : ses événements
// sont dans l’historique, ce qu’Iris Nuit écrit est dans la file. Le SDK y
// pointe par baseURL, avec une clé factice : rien n’est créé chez Anthropic,
// rien n’est facturé.

export interface ScenarioNuit {
  // Le déploiement tel que GET /v1/deployments/{id} le rend, par-dessus un
  // déploiement actif, planifié à 4 h
  deploiement?: Record<string, unknown>;
  // Ce que fait la session d’une exécution manuelle : ce que l’historique en
  // montre quand deployments.run rend la main, puis ce qui arrive ensuite,
  // dans le premier flux ouvert (un run encore ouvert, sa fin, le repos)
  evenements?: EvenementFaux[];
  suite?: EvenementFaux[];
  // Ce qu’Iris Nuit écrit dans la file pendant la nuit : chemin et contenu
  ecritures?: Record<string, string>;
  // L’usage de la session, rendu par GET /v1/sessions/{id}
  usage?: Record<string, unknown>;
  // Les fils de la session, rendus par GET /v1/sessions/{id}/threads
  fils?: Record<string, unknown>[];
  // Des exécutions passées, les plus récentes d’abord, et des sessions déjà
  // là, avec leur historique
  executions?: Record<string, unknown>[];
  sessions?: { session: Record<string, unknown>; evenements: EvenementFaux[] }[];
  // Ce que Claude répond à POST /v1/messages pour le récapitulatif d’une
  // boutique (par son slug, trouvé dans la requête) : l’objet que la sortie
  // structurée rend
  recapitulatifs?: Record<string, { resume: string; tendances: string[] }>;
}

export const DEPLOIEMENT_FAUX = "depl_faux_nuit";

export async function demarrerFausseApiNuit(scenario: ScenarioNuit = {}, { port = 0 } = {}) {
  const requetes: RequeteAgents[] = [];
  // La file de nuit, par chemin
  const memoires = new Map<string, Record<string, unknown>>();
  const executions: Record<string, unknown>[] = [...(scenario.executions ?? [])];
  const sessions = new Map<string, Record<string, unknown>>();
  const historiques = new Map<string, Record<string, unknown>[]>();
  for (const { session, evenements } of scenario.sessions ?? []) {
    sessions.set(String(session.id), { type: "session", status: "idle", ...session });
    historiques.set(
      String(session.id),
      evenements.map((evenement, rang) => ({ id: `sevt_${String(session.id)}_${rang + 1}`, processed_at: "2026-12-09T03:20:00Z", ...evenement })),
    );
  }
  const flux = new Set<ServerResponse>();
  const suites = new Map<string, EvenementFaux[]>();
  let lancees = 0;
  let numero = 0;
  const maintenant = () => new Date().toISOString();
  const deploiement: Record<string, unknown> = {
    type: "deployment",
    id: DEPLOIEMENT_FAUX,
    name: "Traitement de nuit",
    description: null,
    agent: { type: "agent", id: "agent_faux_nuit", version: 1 },
    environment_id: "env_faux_nuit",
    resources: [{ type: "memory_store", memory_store_id: "memstore_faux_nuit", access: "read_write", instructions: "La file de nuit." }],
    schedule: {
      type: "cron",
      expression: "0 4 * * *",
      timezone: "Europe/Paris",
      last_run_at: "2026-12-09T03:00:00Z",
      upcoming_runs_at: ["2026-12-10T03:00:00Z", "2026-12-11T03:00:00Z", "2026-12-12T03:00:00Z"],
    },
    budget: { type: "limit", max_list_cost: { amount: "300", currency: "USD" } },
    status: "active",
    paused_reason: null,
    initial_events: [],
    vault_ids: [],
    metadata: {},
    async_tools: { type: "disabled" },
    archived_at: null,
    created_at: "2026-12-07T09:00:00Z",
    updated_at: "2026-12-07T09:00:00Z",
    ...scenario.deploiement,
  };

  const ecrire = (store: string, path: string, content: string) => {
    const existant = memoires.get(path);
    const memoire = {
      type: "memory",
      id: existant?.id ?? `mem_faux_${memoires.size + 1}`,
      memory_store_id: store,
      memory_version_id: `memver_faux_${(numero += 1)}`,
      path,
      content,
      content_sha256: createHash("sha256").update(content, "utf8").digest("hex"),
      content_size_bytes: Buffer.byteLength(content),
      created_at: existant?.created_at ?? maintenant(),
      updated_at: maintenant(),
    };
    memoires.set(path, memoire);
    return memoire;
  };
  // Une mémoire telle qu’une liste la rend : sans contenu, sauf en view=full
  const vue = (memoire: Record<string, unknown>, complete: boolean) => ({ ...memoire, content: complete ? memoire.content : null });

  const serveur = createServer(async (req, res) => {
    let texte = "";
    for await (const morceau of req) texte += morceau;
    const methode = req.method ?? "GET";
    const adresse = new URL(req.url ?? "/", "http://fausse-api");
    const chemin = adresse.pathname;
    const parametres = Object.fromEntries(adresse.searchParams);
    const corps = texte ? (JSON.parse(texte) as Record<string, unknown>) : {};
    requetes.push({ methode, chemin, parametres, corps, entetes: req.headers });
    const repondre = (valeur: unknown, statut = 200) => {
      res.writeHead(statut, { "content-type": "application/json" });
      res.end(JSON.stringify(valeur));
    };
    const erreur = (statut: number, type: string, message: string) => repondre({ type: "error", error: { type, message } }, statut);

    // La file de nuit : lister sous un préfixe, créer, lire, réécrire
    const fichiers = chemin.match(/^\/v1\/memory_stores\/([^/]+)\/memories$/);
    if (fichiers?.[1] && methode === "GET") {
      const prefixe = parametres.path_prefix ?? "/";
      const trouves = [...memoires.values()].filter(({ path }) => String(path).startsWith(prefixe));
      trouves.sort((a, b) => String(a.path).localeCompare(String(b.path)));
      return repondre({ data: trouves.map((memoire) => vue(memoire, parametres.view === "full")), next_page: null });
    }
    if (fichiers?.[1] && methode === "POST") {
      const { path, content } = corps as { path: string; content: string };
      // Comme la vraie API : un chemin déjà pris est un conflit
      if (memoires.has(path)) return erreur(409, "memory_path_conflict_error", `${path} existe déjà`);
      return repondre(vue(ecrire(fichiers[1], path, content), false));
    }
    const fichier = chemin.match(/^\/v1\/memory_stores\/([^/]+)\/memories\/([^/]+)$/);
    const trouve = fichier ? [...memoires.values()].find(({ id }) => id === fichier[2]) : undefined;
    if (fichier?.[1] && trouve && methode === "GET") return repondre(vue(trouve, parametres.view !== "basic"));
    if (fichier?.[1] && trouve && methode === "POST") {
      return repondre(vue(ecrire(fichier[1], String(trouve.path), String(corps.content ?? trouve.content)), false));
    }
    if (fichier) return erreur(404, "not_found_error", `mémoire ${fichier[2]} introuvable`);

    // Le déploiement : le lire, le mettre en pause, l’en sortir
    const surDeploiement = chemin.match(/^\/v1\/deployments\/([^/]+)(?:\/(run|pause|unpause))?$/);
    if (surDeploiement && surDeploiement[1] !== deploiement.id) return erreur(404, "not_found_error", `déploiement ${surDeploiement[1]} introuvable`);
    if (surDeploiement && methode === "GET" && !surDeploiement[2]) return repondre(deploiement);
    if (surDeploiement?.[2] === "pause") {
      Object.assign(deploiement, { status: "paused", paused_reason: { type: "manual" }, updated_at: maintenant() });
      return repondre(deploiement);
    }
    if (surDeploiement?.[2] === "unpause") {
      Object.assign(deploiement, { status: "active", paused_reason: null, updated_at: maintenant() });
      return repondre(deploiement);
    }

    // Une exécution manuelle : la session naît en cours, avec tout ce que la
    // nuit y fera, et la file reçoit ce qu’Iris Nuit y écrit
    if (surDeploiement?.[2] === "run") {
      const session = `sesn_faux_nuit_${(lancees += 1)}`;
      const execution = {
        type: "deployment_run",
        id: `drun_faux_${executions.length + 1}`,
        agent: deploiement.agent,
        deployment_id: deploiement.id,
        created_at: maintenant(),
        error: null,
        session_id: session,
        trigger_context: { type: "manual" },
      };
      executions.unshift(execution);
      sessions.set(session, {
        type: "session",
        id: session,
        status: "running",
        title: deploiement.name,
        deployment_id: deploiement.id,
        agent: { ...(deploiement.agent as object), name: "Iris Nuit" },
        usage: scenario.usage ?? {},
        created_at: maintenant(),
      });
      historiques.set(
        session,
        (scenario.evenements ?? []).map((evenement) => ({ id: `sevt_faux_${(numero += 1)}`, processed_at: maintenant(), ...evenement })),
      );
      suites.set(session, scenario.suite ?? []);
      const store = (deploiement.resources as { memory_store_id: string }[])[0]?.memory_store_id ?? "memstore_faux_nuit";
      for (const [path, content] of Object.entries(scenario.ecritures ?? {})) ecrire(store, path, content);
      return repondre(execution);
    }

    // Les exécutions, les plus récentes d’abord ; has_error=true garde celles
    // en échec
    if (methode === "GET" && chemin === "/v1/deployment_runs") {
      const retenues = executions.filter(
        (execution) =>
          (!parametres.deployment_id || execution.deployment_id === parametres.deployment_id) &&
          (parametres.has_error === undefined || Boolean(execution.error) === (parametres.has_error === "true")),
      );
      return repondre({ data: retenues, next_page: null });
    }
    const execution = chemin.match(/^\/v1\/deployment_runs\/([^/]+)$/);
    if (execution) {
      const trouvee = executions.find(({ id }) => id === execution[1]);
      return trouvee ? repondre(trouvee) : erreur(404, "not_found_error", `exécution ${execution[1]} introuvable`);
    }

    // Messages : le récapitulatif de la boutique que cite la requête
    if (methode === "POST" && chemin === "/v1/messages") {
      const contenu = String((corps.messages as { content: string }[])[0]?.content ?? "");
      const reponse = scenario.recapitulatifs?.[contenu.match(/"boutique": "([a-z-]+)"/)?.[1] ?? ""];
      if (!reponse) return erreur(400, "invalid_request_error", "aucun récapitulatif prévu pour cette boutique");
      return repondre({
        id: `msg_faux_${(numero += 1)}`,
        type: "message",
        role: "assistant",
        model: corps.model,
        content: [{ type: "text", text: JSON.stringify(reponse) }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1200, output_tokens: 180, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      });
    }

    // Une session : la lire, lire son historique, ouvrir son flux. Le flux
    // rend l’historique, puis se ferme
    const surSession = chemin.match(/^\/v1\/sessions\/([^/]+)(\/events(?:\/stream)?|\/threads)?$/);
    const session = surSession?.[1] ? sessions.get(surSession[1]) : undefined;
    if (surSession && !session) return erreur(404, "not_found_error", `session ${surSession[1]} introuvable`);
    const historique = historiques.get(surSession?.[1] ?? "") ?? [];
    const statut = historique.some(({ type }) => type === "session.status_terminated")
      ? "terminated"
      : historique.some(({ type }) => type === "session.status_idle")
        ? "idle"
        : session?.status;
    if (session && !surSession?.[2]) return repondre({ ...session, status: statut });
    if (session && surSession?.[2] === "/events") return repondre({ data: historique, next_page: null });
    if (session && surSession?.[2] === "/threads") return repondre({ data: scenario.fils ?? [], next_page: null });
    if (session && surSession?.[1] && surSession[2] === "/events/stream") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.flushHeaders();
      flux.add(res);
      // La suite arrive un peu après l’ouverture du flux : le suivi a déjà
      // relu l’historique
      const suite = suites.get(surSession[1]) ?? [];
      suites.set(surSession[1], []);
      setTimeout(() => {
        for (const evenement of suite) {
          const complet = { id: `sevt_faux_${(numero += 1)}`, processed_at: maintenant(), ...evenement };
          historique.push(complet);
          res.write(`event: ${complet.type}\ndata: ${JSON.stringify(complet)}\n\n`);
        }
        res.end();
        flux.delete(res);
      }, 50);
      return;
    }

    erreur(404, "not_found_error", `${methode} ${chemin}`);
  });

  await new Promise<void>((pret) => serveur.listen(port, "127.0.0.1", pret));
  return {
    url: `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`,
    requetes,
    memoires,
    deploiement,
    fermer: () =>
      new Promise<void>((fin) => {
        for (const ouvert of flux) ouvert.end();
        serveur.close(() => fin());
      }),
  };
}
