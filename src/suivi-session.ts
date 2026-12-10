import { setTimeout as attendre } from "node:timers/promises";
import Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsBudgetLimit } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";
import type {
  BetaManagedAgentsAgentMCPToolUseEvent,
  BetaManagedAgentsAgentToolUseEvent,
  BetaManagedAgentsSessionEvent,
  BetaManagedAgentsSessionStatusIdleEvent,
  BetaManagedAgentsStreamSessionEvents,
  BetaManagedAgentsUserToolConfirmationEventParams,
} from "@anthropic-ai/sdk/resources/beta/sessions/events";
import { evaluationFinale, resultatEnFrancais } from "./grille.ts";

// Le suivi d’une session d’Iris Réclamations : ses événements, traduits en
// lignes lisibles, jusqu’à la fin de l’instruction. Le terminal de
// npm run instruire et la page du conseiller (conseiller/) lisent les mêmes
// lignes. Si le flux se coupe, le suivi se reconnecte sans rien perdre ni
// rien rejouer : un nouveau flux, puis l’historique de la session.

// Une ligne de l’enquête. Son id vient de l’événement d’Anthropic qui la
// produit (sevt_…) : la même ligne garde le même id quand on la relit dans
// l’historique. Son texte est celui que le terminal imprime.
export interface Ligne {
  id: string;
  genre: "message" | "outil" | "sous-agent" | "correcteur" | "erreur" | "depense" | "conseiller" | "budget";
  texte: string;
}

// Un appel d’outil en une ligne : son nom, son premier argument texte (la
// commande de bash, le chemin de read, le motif de grep) coupé à 100 signes,
// puis la permission qui l’a jugé
export function resumerAppel(nom: string, entree: Record<string, unknown>, permission?: string): string {
  const argument = Object.values(entree).find((valeur) => typeof valeur === "string");
  const ligne = typeof argument === "string" ? argument.replace(/\s+/g, " ").trim() : undefined;
  const morceaux = [nom, ligne && (ligne.length > 100 ? `${ligne.slice(0, 99)}…` : ligne), permission].filter(Boolean);
  return `[outil : ${morceaux.join(" · ")}]`;
}

// La politique qui a jugé un appel, et son issue : « always_allow → allow »,
// « always_ask → ask », « auto → deny (high_risk) ». Un appel refusé avant
// toute politique (un outil éteint) n’a pas d’évaluation
export function resumerPermission({ evaluated_permission: issue, evaluation }: BetaManagedAgentsAgentToolUseEvent | BetaManagedAgentsAgentMCPToolUseEvent): string | undefined {
  if (!issue) return undefined;
  const jugement = evaluation?.type === "auto" ? evaluation.evaluated_permission : undefined;
  const raison = jugement && "reason_code" in jugement ? ` (${jugement.reason_code})` : "";
  return `${evaluation?.type ?? "aucune politique"} → ${issue}${raison}`;
}

// Le début d’un message entre l’agent et un sous-agent, sur une ligne
function extrait(contenu: { type: string; text?: string }[], longueur = 140): string {
  const texte = contenu.map((bloc) => (bloc.type === "text" ? bloc.text : "")).join(" ").replace(/\s+/g, " ").trim();
  return texte.length > longueur ? `${texte.slice(0, longueur - 1)}…` : texte;
}

// Un appel qui attend l’accord du conseiller
export interface AppelEnAttente {
  id: string;
  nom: string;
  entree: Record<string, unknown>;
}

// Ce que l’agent lit quand le conseiller refuse un appel
export const REFUS_CONSEILLER = "Le conseiller n’a pas accordé cet appel : conclus sans, et dis ce qui reste à vérifier.";

// Une évaluation du correcteur : son numéro (à partir de 1), son verdict et
// son explication
export interface Evaluation {
  numero: number;
  resultat: string;
  explication: string;
}

// La dépense d’une session et son plafond, en cents
export interface EtatBudget {
  depense: number;
  plafond: number;
}

// Le plafond qu’on propose quand le budget est atteint : le double, et
// toujours au-dessus de la dépense, que l’API compte au-delà du plafond
export function plafondSuivant({ depense, plafond }: EtatBudget): number {
  return Math.max(2 * plafond, depense + 1);
}

// Un plafond en cents, tel que l’API l’attend : un entier en texte, en USD
export function budgetEnCents(cents: number): BetaManagedAgentsBudgetLimit {
  return { type: "limit", max_list_cost: { amount: String(cents), currency: "USD" } };
}

export const dollars = (cents: number) => `${(cents / 100).toFixed(2)} $`;

const nomDeLOutil = (evenement: BetaManagedAgentsAgentToolUseEvent | BetaManagedAgentsAgentMCPToolUseEvent) =>
  evenement.type === "agent.mcp_tool_use" ? `${evenement.name} (${evenement.mcp_server_name})` : evenement.name;

// La réponse du conseiller à un appel : la même ligne qu’on l’écrive en
// répondant ou qu’on la relise dans l’historique (même id)
const ligneConseiller = (appel: string, accorde: boolean): Ligne => ({ id: `${appel}:conseiller`, genre: "conseiller", texte: `[conseiller : ${accorde ? "accordé" : "refusé"}]\n` });

// Ce que dit un événement, en une ligne ; rien pour ceux qui ne disent rien au
// conseiller (statuts, débuts de requête, échos de nos propres envois)
export function decrire(evenement: BetaManagedAgentsSessionEvent, plafond: number): Ligne | undefined {
  const { id } = evenement;
  switch (evenement.type) {
    case "agent.message": {
      const texte = evenement.content.map((bloc) => (bloc.type === "text" ? bloc.text : "")).join("");
      return { id, genre: "message", texte: `${texte}\n\n` };
    }
    case "agent.tool_use":
    case "agent.mcp_tool_use":
      return { id, genre: "outil", texte: `${resumerAppel(nomDeLOutil(evenement), evenement.input, resumerPermission(evenement))}\n` };
    // Le flux principal ne montre des sous-agents que leurs échanges avec
    // l’agent : la tâche confiée, puis le rapport rendu
    case "agent.thread_message_sent":
      return { id, genre: "sous-agent", texte: `[→ ${evenement.to_agent_name ?? "sous-agent"} : ${extrait(evenement.content)}]\n` };
    case "agent.thread_message_received":
      return { id, genre: "sous-agent", texte: `[← ${evenement.from_agent_name ?? "sous-agent"} : ${extrait(evenement.content)}]\n` };
    case "span.outcome_evaluation_start":
      return { id, genre: "correcteur", texte: `[correcteur : évaluation ${evenement.iteration + 1}, contre la grille]\n` };
    case "span.outcome_evaluation_end":
      return {
        id,
        genre: "correcteur",
        texte: `[correcteur : évaluation ${evenement.iteration + 1}, ${resultatEnFrancais(evenement.result)}]\n${evenement.explanation.trim().replace(/^/gm, "  │ ")}\n\n`,
      };
    // Un serveur MCP injoignable ou un jeton refusé n’arrêtent pas la
    // session : l’agent continue sans ses outils
    case "session.error":
      return { id, genre: "erreur", texte: `[erreur ${evenement.error.type} : ${evenement.error.message}]\n` };
    // La dépense de la session au prix public, relevée avant chaque repos
    case "session.usage":
      return evenement.usage.list_cost
        ? { id, genre: "depense", texte: `[dépense : ${dollars(Number(evenement.usage.list_cost.amount))} sur ${dollars(plafond)}]\n` }
        : undefined;
    case "user.tool_confirmation":
      return ligneConseiller(evenement.tool_use_id, evenement.result === "allow");
    default:
      return undefined;
  }
}

export interface OptionsSuivi {
  session: string;
  // La session a un objectif : l’instruction n’est finie qu’à la dernière
  // évaluation du correcteur
  objectif?: boolean;
  // Le plafond de la session, en cents
  budget: number;
  surLigne?: (ligne: Ligne) => void;
  // La réponse du conseiller à un appel qui attend son accord ; sans
  // conseiller pour répondre, l’appel est refusé
  accorder?: (appel: AppelEnAttente) => Promise<boolean>;
  // Le nouveau plafond quand la session atteint le sien, en cents ; rien pour
  // la laisser au repos
  relever?: (etat: EtatBudget) => Promise<number | undefined>;
  // Le premier envoi (le dossier, l’objectif) : il part une fois le flux
  // ouvert, car un flux ne livre que ce qui arrive après son ouverture
  envoyer?: () => Promise<unknown>;
  // La session tourne déjà (le serveur redémarre) : on commence par relire
  // son historique, et on ne renvoie rien
  reprise?: boolean;
  // Dit combien d’événements l’historique a rendus à chaque reprise
  surReprise?: (relus: number) => void;
  signal?: AbortSignal;
}

export interface FinDuSuivi {
  // Les messages de l’agent, dans l’ordre
  messages: string[];
  evaluations: Evaluation[];
  // La session s’est arrêtée à son plafond, sans relève
  auPlafond: boolean;
}

// Une coupure du réseau : la connexion tombe sans réponse de l’API. On se
// reconnectera. Une réponse d’erreur de l’API (401, 404…), un arrêt demandé ou
// une erreur de notre code ne sont pas des coupures : ils remontent
export const estUneCoupure = (erreur: unknown) => erreur instanceof Anthropic.APIConnectionError;

// Les événements d’un flux, jusqu’à sa fin ou sa coupure
export async function* lireFlux(flux: AsyncIterable<BetaManagedAgentsStreamSessionEvents>) {
  try {
    for await (const evenement of flux) {
      // Les aperçus (event_start, event_delta) n’arrivent que sur demande, et
      // n’ont pas d’id : ce flux ne les demande pas
      if (evenement.type !== "event_start" && evenement.type !== "event_delta") yield evenement;
    }
  } catch (erreur) {
    // Pendant la lecture, la connexion qui tombe remonte en erreur de
    // connexion du SDK, ou en erreur du fetch (TypeError : terminated)
    if (!estUneCoupure(erreur) && !(erreur instanceof TypeError)) throw erreur;
  }
}

// Suit une session jusqu’à la fin de l’instruction, et se reconnecte si le
// flux se coupe en route
export async function suivreSession(client: Anthropic, options: OptionsSuivi): Promise<FinDuSuivi> {
  const { session, objectif = false, surLigne = () => {}, accorder = async () => false, relever = async () => undefined, envoyer, surReprise = () => {}, signal } = options;
  const vus = new Set<string>(); // les événements déjà lus
  const lignes = new Set<string>(); // les lignes déjà écrites
  const enAttente = new Map<string, AppelEnAttente>(); // les appels qui demandent un accord
  const repondus = new Set<string>(); // ceux dont la réponse est partie
  const decisions = new Map<string, boolean>(); // les réponses du conseiller, données une fois
  const etat: EtatBudget = { depense: 0, plafond: options.budget };
  const messages: string[] = [];
  const evaluations: Evaluation[] = [];

  const ecrire = (ligne: Ligne | undefined) => {
    if (!ligne || lignes.has(ligne.id)) return;
    lignes.add(ligne.id);
    surLigne(ligne);
  };

  // Ce qu’un événement apprend du travail de l’agent
  const noter = (evenement: BetaManagedAgentsSessionEvent) => {
    vus.add(evenement.id);
    if (evenement.type === "agent.message") {
      messages.push(evenement.content.map((bloc) => (bloc.type === "text" ? bloc.text : "")).join(""));
    } else if ((evenement.type === "agent.tool_use" || evenement.type === "agent.mcp_tool_use") && evenement.evaluated_permission === "ask") {
      enAttente.set(evenement.id, { id: evenement.id, nom: nomDeLOutil(evenement), entree: evenement.input });
    } else if (evenement.type === "user.tool_confirmation") {
      repondus.add(evenement.tool_use_id);
    } else if (evenement.type === "session.usage" && evenement.usage.list_cost) {
      etat.depense = Number(evenement.usage.list_cost.amount);
    } else if (evenement.type === "span.outcome_evaluation_end") {
      evaluations.push({ numero: evenement.iteration + 1, resultat: evenement.result, explication: evenement.explanation });
    }
    ecrire(decrire(evenement, etat.plafond));
  };

  // Ce qu’on fait d’un repos : répondre aux appels en attente, relever le
  // budget, ou constater la fin. Rend la fin du suivi, s’il est fini
  const auRepos = async ({ stop_reason: arret }: BetaManagedAgentsSessionStatusIdleEvent): Promise<"fini" | "plafond" | undefined> => {
    if (arret.type === "requires_action") {
      // Le conseiller répond à chaque appel qui attend encore. Un ID inconnu
      // ou déjà répondu ne se confirme pas (l’API rendrait une 400) : la
      // session repasse parfois au repos sur des appels déjà tranchés
      const reponses: BetaManagedAgentsUserToolConfirmationEventParams[] = [];
      for (const id of arret.event_ids) {
        const appel = enAttente.get(id);
        if (!appel || repondus.has(id)) continue;
        // Une réponse donnée dont l’envoi a échoué repart sans reposer la question
        const accorde = decisions.get(id) ?? (await accorder(appel));
        decisions.set(id, accorde);
        ecrire(ligneConseiller(id, accorde));
        reponses.push(
          accorde
            ? { type: "user.tool_confirmation", tool_use_id: id, result: "allow" }
            : { type: "user.tool_confirmation", tool_use_id: id, result: "deny", deny_message: REFUS_CONSEILLER },
        );
      }
      if (reponses.length) await client.beta.sessions.events.send(session, { events: reponses });
      for (const { tool_use_id: id } of reponses) repondus.add(id);
      return undefined;
    }
    if (arret.type === "budget_reached") {
      // Le plafond est atteint : la session attend au repos, son bac à sable
      // et son historique gardés. Le relever la fait repartir
      const nouveau = await relever({ ...etat });
      if (!nouveau) {
        ecrire({ id: `budget:${etat.plafond}`, genre: "budget", texte: `[budget atteint : ${dollars(etat.depense)} sur ${dollars(etat.plafond)}, la session reste au repos]\n` });
        return "plafond";
      }
      await client.beta.sessions.update(session, { budget: budgetEnCents(nouveau) });
      ecrire({ id: `budget:${nouveau}`, genre: "budget", texte: `[budget relevé à ${dollars(nouveau)}]\n` });
      etat.plafond = nouveau;
      return undefined;
    }
    // Avec un objectif, un repos avant la dernière évaluation ne met pas fin
    // à l’instruction : on attend tant que la session dit le correcteur au
    // travail
    if (objectif && !evaluations.some(({ resultat }) => evaluationFinale(resultat))) {
      const { outcome_evaluations: enCours } = await client.beta.sessions.retrieve(session);
      if (enCours.some(({ result }) => ["pending", "running", "evaluating"].includes(result))) return undefined;
    }
    // Le travail est fini (end_turn), refusé ou à court de reprises
    return "fini";
  };

  let reprendre = options.reprise ?? false;
  let coupures = 0;
  for (;;) {
    let fin: "fini" | "plafond" | undefined;
    try {
      // Le flux s’ouvre d’abord : il garde tout ce qui arrive pendant qu’on
      // relit l’historique
      const flux = await client.beta.sessions.events.stream(session, {}, { signal });
      try {
        if (reprendre) {
          // L’historique : tout ce qui s’est passé pendant la coupure. On le
          // lit sans agir, puis on reprend là où la session en est
          let dernier: BetaManagedAgentsSessionEvent | undefined;
          let relus = 0;
          for await (const evenement of client.beta.sessions.events.list(session, {}, { signal })) {
            relus += 1;
            if (evenement.type.startsWith("session.status_")) dernier = evenement;
            if (!vus.has(evenement.id)) noter(evenement);
          }
          surReprise(relus);
          if (dernier?.type === "session.status_terminated") fin = "fini";
          else if (dernier?.type === "session.status_idle") fin = await auRepos(dernier);
        } else if (envoyer) {
          await envoyer();
        }
        if (!fin) {
          for await (const evenement of lireFlux(flux)) {
            // Un événement déjà lu dans l’historique revient parfois dans le flux
            if (vus.has(evenement.id)) continue;
            coupures = 0;
            noter(evenement);
            if (evenement.type === "session.status_idle") fin = await auRepos(evenement);
            else if (evenement.type === "session.status_terminated") fin = "fini";
            if (fin) break;
          }
        }
      } finally {
        flux.controller.abort();
      }
    } catch (erreur) {
      // Le réseau tombe aussi pendant qu’on se reconnecte ou qu’on relit
      // l’historique : c’est une coupure de plus
      if (!estUneCoupure(erreur)) throw erreur;
    }
    if (fin) return { messages, evaluations, auPlafond: fin === "plafond" };
    // Le flux s’est fermé avant la fin : on se reconnecte, et on relit
    // l’historique pour ne rien manquer
    coupures += 1;
    if (coupures > 5) throw new Error(`Le flux de la session ${session} se coupe sans cesse : abandon du suivi`);
    reprendre = true;
    await attendre(500 * coupures, undefined, { signal });
  }
}
