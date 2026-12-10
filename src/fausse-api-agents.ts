import { createHash } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

// Une fausse API des agents gérés, servie en local : elle reçoit les fichiers
// téléversés, ouvre des coffres, crée des sessions, garde ouvert leur flux
// d’événements et y écrit, dès qu’un message arrive, les événements que le
// scénario lui donne ; puis elle rend les sorties de l’agent. Elle liste et
// supprime aussi ce qu’elle garde (sessions, fichiers, coffres, stores,
// mémoires et leurs versions), pour npm run rgpd. Le SDK y pointe par baseURL,
// avec une clé factice : rien n’est créé chez Anthropic, rien n’est facturé.

// Un événement de la session : son type et ses champs, sans id ni date (la
// fausse API les ajoute)
export interface EvenementFaux {
  type: string;
  [champ: string]: unknown;
}

// Une session telle que la fausse API l’a créée : son titre et ses
// métadonnées disent quel dossier elle instruit
export type SessionFausse = Record<string, unknown> & { id: string; metadata: Record<string, string> };

// Une valeur du scénario, la même pour toutes les sessions, ou propre à
// chacune : une fonction de la session
type ParSession<T> = T | ((session: SessionFausse) => T);

export interface ScenarioAgents {
  // Ce que fait l’agent après le message du dossier, jusqu’au repos
  evenements: ParSession<EvenementFaux[]>;
  // Ce qu’il fait après chaque relance (les réponses du conseiller aux appels
  // en attente, un budget relevé), une suite par relance. Le flux reste
  // ouvert tant qu’il en reste une
  suites?: ParSession<EvenementFaux[][]>;
  // L’usage de la session, lu une fois au repos
  usage?: ParSession<object>;
  // Les évaluations du correcteur que rend GET /v1/sessions/{id}
  evaluations?: object[];
  // La dernière version de l’agent : celle d’une session qui n’en épingle aucune
  version?: number;
  // Les versions de l’agent, telles que les rend GET /v1/agents/{id}/versions
  versions?: object[];
  // Les serveurs MCP que déclare l’agent, tels que les rend GET /v1/agents/{id}
  serveursMcp?: object[];
  // Ce que l’agent écrit dans /mnt/session/outputs/, listé par
  // GET /v1/files?scope_id=<session> après autant de listes vides que
  // listesVides, puis autant de listes qui ne portent que la première sortie
  // que listesPartielles : les sorties arrivent parfois après le repos, et pas
  // toutes ensemble
  sorties?: ParSession<{ nom: string; contenu: string }[]>;
  listesVides?: number;
  listesPartielles?: number;
  // Ce qui existe déjà avant le test : des sessions (archivées ou non, en cours
  // ou au repos), des coffres, des stores de mémoire, des fichiers, et des
  // mémoires avec leurs versions, la plus ancienne d’abord
  existants?: {
    sessions?: Record<string, unknown>[];
    coffres?: Record<string, unknown>[];
    stores?: Record<string, unknown>[];
    fichiers?: Record<string, unknown>[];
    memoires?: { store: string; id: string; path: string; versions: { id: string; operation: "created" | "modified"; content: string }[] }[];
  };
  // Une coupure du flux : il se ferme après ce nombre d’événements du premier
  // déroulé, et la session continue sans lui. Ce qui suit n’est lisible que
  // dans l’historique (GET /v1/sessions/{id}/events), ou dans un nouveau flux
  coupure?: number;
  // Un nouveau flux commence par renvoyer tout l’historique de la session :
  // le suivi doit sauter ce qu’il a déjà lu
  rejouer?: boolean;
}

// Une requête reçue, pour les tests
export interface RequeteAgents {
  methode: string;
  chemin: string;
  parametres: Record<string, string>;
  corps: Record<string, unknown>;
  entetes: IncomingHttpHeaders;
}

export async function demarrerFausseApiAgents(scenario: ScenarioAgents, { port = 0 } = {}) {
  const requetes: RequeteAgents[] = [];
  const sessions = new Map<string, Record<string, unknown>>();
  // La valeur du scénario pour une session
  const pour = <T>(valeur: ParSession<T>, session: string): T =>
    typeof valeur === "function" ? (valeur as (lue: SessionFausse) => T)(sessions.get(session) as SessionFausse) : valeur;
  // Le contenu de chaque sortie déjà listée, par son ID
  const contenusDesSorties = new Map<string, string>();
  const flux = new Map<string, ServerResponse>();
  const coffres = new Map<string, { coffre: Record<string, unknown>; identifiants: object[] }>();
  let fichiers = 0;
  // Les fichiers téléversés, et ceux qui existaient déjà
  const televerses = new Map<string, Record<string, unknown>>();
  let listesVides = scenario.listesVides ?? 0;
  let listesPartielles = scenario.listesPartielles ?? 0;
  let numero = 0;
  // Les suites que chaque session n’a pas encore déroulées
  const suites = new Map<string, EvenementFaux[][]>();
  // L’historique de chaque session : tout ce qui s’y est passé, flux ouvert
  // ou non, nos envois compris (la vraie API les garde aussi)
  const historiques = new Map<string, Record<string, unknown>[]>();
  const coupees = new Set<string>();
  const stores: Record<string, unknown>[] = [];
  // Les mémoires des stores, et toutes leurs versions : une version par
  // écriture, une de plus à la suppression. La tête d’une mémoire vivante est
  // sa dernière version
  const memoiresDesStores = new Map<string, { store: string; id: string; path: string; content: string; vivante: boolean }>();
  const versions: Record<string, unknown>[] = [];
  const existants = scenario.existants ?? {};
  const avant = "2026-08-01T10:00:00Z";
  for (const session of existants.sessions ?? []) {
    sessions.set(String(session.id), { type: "session", status: "idle", metadata: {}, resources: [], created_at: avant, updated_at: avant, archived_at: null, ...session });
  }
  for (const coffre of existants.coffres ?? []) {
    coffres.set(String(coffre.id), { coffre: { type: "vault", metadata: {}, created_at: avant, updated_at: avant, archived_at: null, ...coffre }, identifiants: [] });
  }
  for (const store of existants.stores ?? []) stores.push({ type: "memory_store", metadata: {}, archived_at: null, created_at: avant, updated_at: avant, ...store });
  for (const fichier of existants.fichiers ?? []) {
    televerses.set(String(fichier.id), { type: "file", mime_type: "application/octet-stream", size_bytes: 0, created_at: avant, downloadable: false, ...fichier });
  }
  for (const { store, id, path, versions: suite } of existants.memoires ?? []) {
    memoiresDesStores.set(id, { store, id, path, content: suite.at(-1)?.content ?? "", vivante: true });
    for (const version of suite) {
      versions.push({ type: "memory_version", ...version, memory_id: id, memory_store_id: store, path, created_at: avant, redacted_at: null });
    }
  }
  const nouvelleVersion = (memoire: { store: string; id: string; path: string }, operation: string, content: string | null) => {
    const version = { type: "memory_version", id: `memver_faux_${versions.length + 1}`, memory_id: memoire.id, memory_store_id: memoire.store, path: memoire.path, operation, content, created_at: new Date().toISOString(), redacted_at: null };
    versions.push(version);
    return version;
  };
  const garder = (session: string, evenement: Record<string, unknown>) => {
    numero += 1;
    const complet = { id: `sevt_faux_${numero}`, processed_at: new Date().toISOString(), ...evenement };
    historiques.get(session)?.push(complet);
    return complet;
  };

  // Écrit des événements dans l’historique et dans le flux d’une session, puis
  // ferme le flux si le scénario n’a plus rien à dire. Une coupure ferme le
  // flux en route : la suite n’est plus que dans l’historique
  const derouler = (session: string, evenements: EvenementFaux[]) => {
    if (!historiques.has(session)) return;
    const couper = scenario.coupure !== undefined && !coupees.has(session) ? scenario.coupure : Infinity;
    evenements.forEach((evenement, rang) => {
      const complet = garder(session, evenement);
      const ouvert = flux.get(session);
      if (rang === couper) {
        coupees.add(session);
        ouvert?.end();
        flux.delete(session);
      }
      flux.get(session)?.write(`event: ${evenement.type}\ndata: ${JSON.stringify(complet)}\n\n`);
    });
    if (!suites.get(session)?.length) {
      flux.get(session)?.end();
      flux.delete(session);
    }
  };
  const suivante = (session: string) => suites.get(session)?.shift() ?? [];

  const serveur = createServer(async (req, res) => {
    let texte = "";
    for await (const morceau of req) texte += morceau;
    const methode = req.method ?? "GET";
    const adresse = new URL(req.url ?? "/", "http://fausse-api");
    const chemin = adresse.pathname;
    const parametres = Object.fromEntries(adresse.searchParams);
    // Un téléversement arrive en multipart : on n’en garde que le nom du fichier
    const multipart = req.headers["content-type"]?.startsWith("multipart/form-data");
    const corps = multipart
      ? { fichier: texte.match(/filename="([^"]+)"/)?.[1] ?? "" }
      : texte
        ? (JSON.parse(texte) as Record<string, unknown>)
        : {};
    requetes.push({ methode, chemin, parametres, corps, entetes: req.headers });
    const repondre = (valeur: unknown, statut = 200) => {
      res.writeHead(statut, { "content-type": "application/json" });
      res.end(JSON.stringify(valeur));
    };
    const maintenant = new Date().toISOString();

    // Lire l’agent : sa dernière version, ou celle demandée
    const agent = chemin.match(/^\/v1\/agents\/([^/]+)$/);
    if (methode === "GET" && agent?.[1]) {
      return repondre({
        id: agent[1],
        type: "agent",
        name: "Iris Réclamations",
        version: Number(parametres.version ?? scenario.version ?? 1),
        model: { id: "claude-opus-5-5" },
        system: "Tu es Iris Réclamations.",
        tools: [],
        mcp_servers: scenario.serveursMcp ?? [],
        skills: [],
        metadata: {},
      });
    }

    // Téléverser un fichier, puis le supprimer
    if (methode === "POST" && chemin === "/v1/files") {
      fichiers += 1;
      const televerse = {
        id: `file_faux_${fichiers}`,
        type: "file",
        filename: corps.fichier,
        mime_type: "application/octet-stream",
        size_bytes: texte.length,
        created_at: maintenant,
        downloadable: false,
      };
      televerses.set(televerse.id, televerse);
      return repondre(televerse);
    }
    const fichier = chemin.match(/^\/v1\/files\/([^/]+)$/);
    if (methode === "DELETE" && fichier?.[1]) {
      televerses.delete(fichier[1]);
      return repondre({ id: fichier[1], type: "file_deleted" });
    }
    // Les fichiers de l’espace de travail, hors de toute session
    if (methode === "GET" && chemin === "/v1/files" && !parametres.scope_id) {
      return repondre({ data: [...televerses.values()], has_more: false, first_id: null, last_id: null, next_page: null });
    }

    // Les sorties d’une session, puis le contenu de chacune. Propres à chaque
    // session, elles ont des ID propres à chaque session
    const sortiesDe = (session?: string) => {
      const propres = typeof scenario.sorties === "function";
      const liste = propres ? (session && sessions.has(session) ? pour(scenario.sorties ?? [], session) : []) : ((scenario.sorties ?? []) as { nom: string; contenu: string }[]);
      return liste.map(({ nom, contenu }, rang) => ({
        id: propres ? `file_sortie_${session}_${rang + 1}` : `file_sortie_${rang + 1}`,
        type: "file",
        filename: nom,
        mime_type: "text/plain",
        size_bytes: Buffer.byteLength(contenu),
        created_at: maintenant,
        downloadable: true,
        contenu,
      }));
    };
    // La liste d’une session porte aussi la copie de chaque pièce montée, qui ne
    // se télécharge pas
    if (methode === "GET" && chemin === "/v1/files" && parametres.scope_id) {
      const montees = ((sessions.get(parametres.scope_id)?.resources ?? []) as { type: string; mount_path: string }[])
        .filter(({ type }) => type === "file")
        .map(({ mount_path }, rang) => ({
        id: `file_copie_${rang + 1}`,
        type: "file",
        filename: mount_path.split("/").at(-1),
        mime_type: "application/octet-stream",
        size_bytes: 0,
        created_at: maintenant,
        downloadable: false,
      }));
      const sorties = sortiesDe(parametres.scope_id);
      for (const { id, contenu: lu } of sorties) contenusDesSorties.set(id, lu);
      const ecrites = sorties.map(({ contenu: _contenu, ...metadonnees }) => metadonnees);
      if (listesVides > 0) {
        listesVides -= 1;
        return repondre({ data: [], next_page: null });
      }
      if (listesPartielles > 0) {
        listesPartielles -= 1;
        return repondre({ data: [...montees, ...ecrites.slice(0, 1)], next_page: null });
      }
      return repondre({ data: [...montees, ...ecrites], next_page: null });
    }
    const contenu = chemin.match(/^\/v1\/files\/([^/]+)\/content$/);
    const sortie = contenu?.[1] ? (contenusDesSorties.get(contenu[1]) ?? sortiesDe().find(({ id }) => id === contenu[1])?.contenu) : undefined;
    if (methode === "GET" && sortie !== undefined) {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      return res.end(sortie);
    }

    // Les stores de mémoire : listés, et créés au premier dossier d’un client
    if (methode === "GET" && chemin === "/v1/memory_stores") {
      const listes = parametres.include_archived === "true" ? stores : stores.filter((store) => !store.archived_at);
      return repondre({ data: listes, next_page: null });
    }
    // Supprimer un store : ses mémoires et leurs versions partent avec lui
    const unStore = chemin.match(/^\/v1\/memory_stores\/([^/]+)$/);
    if (methode === "DELETE" && unStore?.[1]) {
      const rang = stores.findIndex((store) => store.id === unStore[1]);
      if (rang < 0) return repondre({ type: "error", error: { type: "not_found_error", message: `${unStore[1]} introuvable` } }, 404);
      stores.splice(rang, 1);
      for (const [id, memoire] of memoiresDesStores) if (memoire.store === unStore[1]) memoiresDesStores.delete(id);
      for (let rangVersion = versions.length - 1; rangVersion >= 0; rangVersion -= 1) {
        if (versions[rangVersion]?.memory_store_id === unStore[1]) versions.splice(rangVersion, 1);
      }
      return repondre({ id: unStore[1], type: "memory_store_deleted" });
    }
    if (methode === "POST" && chemin === "/v1/memory_stores") {
      const store = { type: "memory_store", id: `memstore_faux_${stores.length + 1}`, name: corps.name, description: corps.description ?? null, metadata: corps.metadata ?? {}, archived_at: null, created_at: maintenant, updated_at: maintenant };
      stores.push(store);
      return repondre(store);
    }

    // Une fiche écrite dans un store de mémoire : la fausse API la garde dans
    // ses requêtes et rend son identifiant
    const memoires = chemin.match(/^\/v1\/memory_stores\/([^/]+)\/memories$/);
    if (methode === "POST" && memoires?.[1]) {
      const { path, content } = corps as { path: string; content: string };
      const memoire = { store: memoires[1], id: `mem_faux_${memoiresDesStores.size + 1}`, path, content, vivante: true };
      memoiresDesStores.set(memoire.id, memoire);
      const version = nouvelleVersion(memoire, "created", content);
      return repondre({ type: "memory", id: memoire.id, memory_store_id: memoires[1], memory_version_id: version.id, path, content_size_bytes: Buffer.byteLength(content) });
    }
    // Les mémoires vivantes d’un store, sous un préfixe
    if (methode === "GET" && memoires?.[1]) {
      const prefixe = parametres.path_prefix ?? "/";
      const data = [...memoiresDesStores.values()]
        .filter(({ store, path, vivante }) => vivante && store === memoires[1] && path.startsWith(prefixe))
        .map(({ id, store, path, content }) => ({
          type: "memory",
          id,
          memory_store_id: store,
          path,
          content_sha256: createHash("sha256").update(content).digest("hex"),
          content_size_bytes: Buffer.byteLength(content),
          created_at: maintenant,
          updated_at: maintenant,
        }));
      return repondre({ data, next_page: null });
    }
    // Supprimer une mémoire : ses versions restent dans le store, et une
    // version « deleted » s’y ajoute
    const uneMemoire = chemin.match(/^\/v1\/memory_stores\/([^/]+)\/memories\/([^/]+)$/);
    const memoireVisee = uneMemoire?.[2] ? memoiresDesStores.get(uneMemoire[2]) : undefined;
    if (methode === "DELETE" && memoireVisee?.vivante) {
      memoireVisee.vivante = false;
      nouvelleVersion(memoireVisee, "deleted", null);
      return repondre({ id: memoireVisee.id, type: "memory_deleted" });
    }
    // Les versions d’un store, d’une mémoire s’il le faut
    const desVersions = chemin.match(/^\/v1\/memory_stores\/([^/]+)\/memory_versions$/);
    if (methode === "GET" && desVersions?.[1]) {
      const data = versions.filter(
        ({ memory_store_id, memory_id }) => memory_store_id === desVersions[1] && (!parametres.memory_id || memory_id === parametres.memory_id),
      );
      return repondre({ data: data.toReversed(), next_page: null });
    }
    // Caviarder une version : son contenu disparaît, la trace reste. La tête
    // d’une mémoire vivante se refuse (le message de la documentation ; le
    // statut et le type d’erreur réels ne sont pas documentés, 400 est supposé)
    const caviarder = chemin.match(/^\/v1\/memory_stores\/([^/]+)\/memory_versions\/([^/]+)\/redact$/);
    const versionVisee = versions.find(({ id }) => id === caviarder?.[2]);
    if (methode === "POST" && versionVisee) {
      const memoire = memoiresDesStores.get(String(versionVisee.memory_id));
      const tete = versions.filter(({ memory_id }) => memory_id === versionVisee.memory_id).at(-1);
      if (memoire?.vivante && tete === versionVisee) {
        return repondre({ type: "error", error: { type: "invalid_request_error", message: "A version that is the current head of a live memory cannot be redacted." } }, 400);
      }
      Object.assign(versionVisee, { content: null, redacted_at: maintenant, redacted_by: { type: "api_actor", api_key_id: "apikey_faux" } });
      return repondre(versionVisee);
    }

    // Les coffres et leurs identifiants. Comme la vraie API, la fausse garde le
    // jeton et ne le rend jamais : un identifiant ne montre que son type et
    // l’adresse de son serveur
    if (methode === "POST" && chemin === "/v1/vaults") {
      const id = `vlt_faux_${coffres.size + 1}`;
      const coffre = { id, type: "vault", display_name: corps.display_name, metadata: corps.metadata ?? {}, archived_at: null, created_at: maintenant, updated_at: maintenant };
      coffres.set(id, { coffre, identifiants: [] });
      return repondre(coffre);
    }
    const dansCoffre = chemin.match(/^\/v1\/vaults\/([^/]+)\/(credentials|archive)$/);
    const coffre = dansCoffre?.[1] ? coffres.get(dansCoffre[1]) : undefined;
    if (coffre && methode === "POST" && dansCoffre?.[2] === "credentials") {
      const { token: _jeton, ...auth } = corps.auth as Record<string, unknown>;
      const identifiant = {
        id: `vcrd_faux_${coffre.identifiants.length + 1}`,
        type: "vault_credential",
        vault_id: coffre.coffre.id,
        display_name: corps.display_name ?? null,
        auth,
        metadata: {},
        archived_at: null,
        created_at: maintenant,
        updated_at: maintenant,
      };
      coffre.identifiants.push(identifiant);
      return repondre(identifiant);
    }
    if (coffre && methode === "GET" && dansCoffre?.[2] === "credentials") return repondre({ data: coffre.identifiants, next_page: null });
    if (coffre && methode === "POST" && dansCoffre?.[2] === "archive") {
      coffre.coffre.archived_at = maintenant;
      return repondre(coffre.coffre);
    }
    if (methode === "GET" && chemin === "/v1/vaults") {
      const tous = [...coffres.values()].map(({ coffre: lu }) => lu);
      return repondre({ data: parametres.include_archived === "true" ? tous : tous.filter((lu) => !lu.archived_at), next_page: null });
    }
    const unCoffre = chemin.match(/^\/v1\/vaults\/([^/]+)$/);
    if (methode === "DELETE" && unCoffre?.[1] && coffres.delete(unCoffre[1])) return repondre({ id: unCoffre[1], type: "vault_deleted" });

    // Créer une session : elle naît au repos, sur la version demandée de l’agent
    if (methode === "POST" && chemin === "/v1/sessions") {
      const id = `sesn_faux_${sessions.size + 1}`;
      const agent = corps.agent as string | { id: string; version?: number };
      const [idAgent, version] =
        typeof agent === "string" ? [agent, scenario.version ?? 1] : [agent.id, agent.version ?? scenario.version ?? 1];
      const session = {
        id,
        type: "session",
        status: "idle",
        agent: { id: idAgent, version, name: "Iris Réclamations" },
        environment_id: corps.environment_id,
        title: corps.title ?? null,
        metadata: corps.metadata ?? {},
        // Un store de mémoire est monté sous /mnt/memory/, à un chemin que
        // l’API rend dans la ressource
        resources: ((corps.resources ?? []) as Record<string, unknown>[]).map((ressource) =>
          ressource.type === "memory_store" ? { access: "read_write", ...ressource, mount_path: `/mnt/memory/${ressource.memory_store_id}` } : ressource,
        ),
        budget: corps.budget ?? null,
        usage: {},
        stats: {},
        created_at: maintenant,
        updated_at: maintenant,
        archived_at: null,
      };
      sessions.set(id, session);
      suites.set(id, [...pour(scenario.suites ?? [], id)]);
      historiques.set(id, []);
      return repondre(session);
    }

    // Le flux d’une session : les en-têtes partent tout de suite, les
    // événements quand un message arrive
    const enFlux = chemin.match(/^\/v1\/sessions\/([^/]+)\/events\/stream$/);
    if (methode === "GET" && enFlux?.[1]) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.flushHeaders();
      flux.set(enFlux[1], res);
      if (scenario.rejouer) {
        for (const evenement of historiques.get(enFlux[1]) ?? []) res.write(`event: ${evenement.type}\ndata: ${JSON.stringify(evenement)}\n\n`);
      }
      // Le client ferme son flux (fin du suivi, reconnexion) : on n’y écrit plus
      res.on("close", () => {
        if (flux.get(enFlux[1] ?? "") === res) flux.delete(enFlux[1] ?? "");
      });
      return;
    }

    // L’historique d’une session, dans l’ordre
    const liste = chemin.match(/^\/v1\/sessions\/([^/]+)\/events$/);
    if (methode === "GET" && liste?.[1]) return repondre({ data: historiques.get(liste[1]) ?? [], next_page: null });

    // Envoyer des événements : le message déroule le scénario dans le flux, les
    // réponses du conseiller sa suite
    const envoi = chemin.match(/^\/v1\/sessions\/([^/]+)\/events$/);
    if (methode === "POST" && envoi?.[1]) {
      repondre({ data: [] });
      for (const evenement of (corps.events ?? []) as EvenementFaux[]) garder(envoi[1], evenement);
      const types = ((corps.events ?? []) as EvenementFaux[]).map((evenement) => evenement.type);
      if (types.includes("user.message")) derouler(envoi[1], pour(scenario.evenements, envoi[1]));
      else if (types.includes("user.tool_confirmation")) {
        // Un outil personnalisé : accordé, il attend son résultat ; refusé, le
        // serveur lui répond lui-même, en erreur
        const maison = new Map(
          (historiques.get(envoi[1]) ?? []).filter(({ type }) => type === "agent.custom_tool_use").map((appel) => [appel.id, appel.name]),
        );
        const confirmations = ((corps.events ?? []) as EvenementFaux[]).filter(({ type }) => type === "user.tool_confirmation");
        const refusees = confirmations.filter(({ tool_use_id: id, result }) => maison.has(id) && result === "deny");
        const resultatsDuServeur = refusees.map(({ tool_use_id: id, deny_message: message }) => ({
          type: "user.custom_tool_result",
          custom_tool_use_id: id,
          content: [{ type: "text", text: `Permission to use ${maison.get(id)} has been rejected. Rejection message: ${message}` }],
          is_error: true,
        }));
        const attendResultat = confirmations.some(({ tool_use_id: id, result }) => maison.has(id) && result === "allow");
        if (!attendResultat) derouler(envoi[1], [...resultatsDuServeur, ...suivante(envoi[1])]);
      } else if (types.includes("user.custom_tool_result")) derouler(envoi[1], suivante(envoi[1]));
      return;
    }

    // Lire une session : au repos, avec l’usage du scénario
    const lecture = chemin.match(/^\/v1\/sessions\/([^/]+)$/);
    const session = lecture?.[1] ? sessions.get(lecture[1]) : undefined;
    if (methode === "GET" && session && lecture?.[1]) return repondre({ ...session, usage: pour(scenario.usage ?? {}, lecture[1]), outcome_evaluations: scenario.evaluations ?? [] });

    // Supprimer une session : refusé tant qu’elle tourne, avec la consigne de
    // la documentation (le statut et le type d’erreur réels ne sont pas
    // documentés, 400 est supposé)
    if (methode === "DELETE" && session && lecture?.[1]) {
      if (session.status === "running") {
        return repondre(
          { type: "error", error: { type: "invalid_request_error", message: "A running session cannot be deleted; send a user.interrupt event and wait for the session to become idle." } },
          400,
        );
      }
      sessions.delete(lecture[1]);
      return repondre({ id: lecture[1], type: "session_deleted" });
    }

    // Mettre à jour une session : un budget relevé la fait repartir, et la
    // suite du scénario se déroule dans son flux
    if (methode === "POST" && session && lecture?.[1]) {
      if ("budget" in corps) session.budget = corps.budget;
      repondre(session);
      derouler(lecture[1], suivante(lecture[1]));
      return;
    }

    // Lister les sessions, puis les versions de l’agent
    if (methode === "GET" && chemin === "/v1/sessions") {
      const listees = [...sessions.values()]
        .filter((lue) => parametres.include_archived === "true" || !lue.archived_at)
        .filter(
          (lue) =>
            !parametres.memory_store_id ||
            ((lue.resources ?? []) as { memory_store_id?: string }[]).some(({ memory_store_id }) => memory_store_id === parametres.memory_store_id),
        );
      return repondre({ data: listees.reverse(), next_page: null, prev_page: null });
    }
    if (methode === "GET" && /^\/v1\/agents\/[^/]+\/versions$/.test(chemin)) {
      return repondre({ data: scenario.versions ?? [], next_page: null });
    }

    repondre({ type: "error", error: { type: "not_found_error", message: `${methode} ${chemin}` } }, 404);
  });

  await new Promise<void>((pret) => serveur.listen(port, "127.0.0.1", pret));
  return {
    url: `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`,
    requetes,
    fermer: () =>
      new Promise<void>((fin) => {
        for (const ouvert of flux.values()) ouvert.end();
        serveur.close(() => fin());
      }),
  };
}
