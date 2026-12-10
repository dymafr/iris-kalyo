import { createReadStream, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsAgent } from "@anthropic-ai/sdk/resources/beta/agents/agents";
import type {
  BetaManagedAgentsAgentMCPToolUseEvent,
  BetaManagedAgentsAgentToolUseEvent,
  BetaManagedAgentsUserDefineOutcomeEventParams,
  BetaManagedAgentsUserMessageEventParams,
  BetaManagedAgentsUserToolConfirmationEventParams,
} from "@anthropic-ai/sdk/resources/beta/sessions/events";
import type { BetaManagedAgentsBudgetLimit, BetaManagedAgentsSessionUsage } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";
import { z } from "zod";
import { fermerCoffre, jetonDuDossier, ouvrirCoffre } from "./coffre.ts";
import { evaluationFinale, resultatEnFrancais } from "./grille.ts";
import { ressourceMemoire } from "./memoire.ts";
import { chargerBoutique } from "./prompt.ts";
import type { Dossier } from "./reclamations.ts";
import { recupererSorties, type Sortie } from "./sorties.ts";

// Les deux fichiers qu’ant apply synchronise : leurs chemins sont les clés de
// claude-lock.json
export const FICHIER_AGENT = "./agents/iris-reclamations.md";
export const FICHIER_ENVIRONNEMENT = "./environments/reclamations.yaml";

// Le nom du serveur MCP du back-office dans la configuration de l’agent
// (mcp_servers)
export const SERVEUR_MCP = "kalyo-shop";

export interface Identifiants {
  agent: string;
  environnement: string;
}

// claude-lock.json vient d’ant apply : on n’en lit que les deux ID
const Verrou = z.object({
  resources: z.object({
    [FICHIER_AGENT]: z.object({ id: z.string() }),
    [FICHIER_ENVIRONNEMENT]: z.object({ id: z.string() }),
  }),
});

export function lireIdentifiants(verrou = "claude-lock.json"): Identifiants {
  let contenu: string;
  try {
    contenu = readFileSync(verrou, "utf8");
  } catch {
    throw new Error(`${verrou} introuvable : lancez d’abord npm run agent:appliquer`);
  }
  const lu = Verrou.safeParse(JSON.parse(contenu));
  if (!lu.success) {
    throw new Error(`${verrou} ne connaît pas ${FICHIER_AGENT} et ${FICHIER_ENVIRONNEMENT} : lancez npm run agent:appliquer`);
  }
  return {
    agent: lu.data.resources[FICHIER_AGENT].id,
    environnement: lu.data.resources[FICHIER_ENVIRONNEMENT].id,
  };
}

// Les fichiers montés dans une session se lisent sous ce dossier du bac à
// sable, en lecture seule
export const RACINE_MONTAGE = "/mnt/session/uploads";

// Les fichiers du dossier : les CGV de la boutique, puis les pièces jointes du
// client, chacun avec son chemin sur le poste et son chemin dans le bac à sable
export function fichiersDuDossier(dossier: Dossier): { local: string; montage: string }[] {
  return [
    { local: `boutiques/${dossier.boutique}/cgv.md`, montage: "/dossier/cgv.md" },
    ...dossier.pieces.map((piece) => ({ local: piece, montage: `/dossier/pieces/${basename(piece)}` })),
  ];
}

// Le dossier part en un seul message : l’en-tête posé par Kalyo, la liste des
// fichiers montés dans le bac à sable, puis le message du client. La boutique
// et le client viennent du compte qui a déposé le dossier, jamais de ce qu’il
// a écrit
export function messageDuDossier(dossier: Dossier): BetaManagedAgentsUserMessageEventParams {
  const boutique = chargerBoutique(dossier.boutique);
  const deposeLe = new Date(dossier.deposeLe).toLocaleString("fr-FR", {
    timeZone: "Europe/Paris",
    dateStyle: "full",
    timeStyle: "short",
  });
  const enTete = [
    "<dossier>",
    `boutique : ${boutique.nom} (${dossier.boutique})`,
    `client : ${dossier.client}`,
    `commande : ${dossier.commande}`,
    // Un client qui revient sur la même commande ouvre un nouveau dossier
    ...(dossier.id !== dossier.commande ? [`dossier : ${dossier.id}`] : []),
    `déposé le : ${deposeLe}, heure de Paris`,
    "</dossier>",
  ].join("\n");
  const fichiers = fichiersDuDossier(dossier).map(({ montage }) => `${RACINE_MONTAGE}${montage}`);
  return {
    type: "user.message",
    content: [
      { type: "text", text: enTete },
      { type: "text", text: `<fichiers>\n${fichiers.join("\n")}\n</fichiers>` },
      { type: "text", text: `<message_client>\n${dossier.message}\n</message_client>\n\nInstruis ce dossier.` },
    ],
  };
}

// Téléverse les fichiers du dossier par l’API Files : chacun reçoit un ID,
// que la session monte dans son bac à sable
export async function televerserDossier(client: Anthropic, dossier: Dossier): Promise<{ id: string; montage: string }[]> {
  const televerses = [];
  for (const { local, montage } of fichiersDuDossier(dossier)) {
    const fichier = await client.files.upload({ file: createReadStream(local) });
    televerses.push({ id: fichier.id, montage });
  }
  return televerses;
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

// Les sous-agents d’un agent (multiagent.subagents.predefined_agents), lus
// chacun sur la version épinglée : « Iris Photos, version 1, claude-haiku-5-5 »
export async function sousAgents(client: Anthropic, agent: BetaManagedAgentsAgent): Promise<string[]> {
  const multiagent = agent.multiagent;
  if (multiagent?.type !== "multiagent_20261001" || multiagent.subagents.type !== "enabled") return [];
  const lus = [];
  for (const { id, version } of multiagent.subagents.predefined_agents) {
    const sousAgent = await client.beta.agents.retrieve(id, { version });
    lus.push(`${sousAgent.name}, version ${sousAgent.version}, ${sousAgent.model.id}`);
  }
  return lus;
}

// Un appel qui attend l’accord du conseiller
export interface AppelEnAttente {
  id: string;
  nom: string;
  entree: Record<string, unknown>;
}

// Ce que l’agent lit quand le conseiller refuse un appel
export const REFUS_CONSEILLER = "Le conseiller n’a pas accordé cet appel : conclus sans, et dis ce qui reste à vérifier.";

// Le lien vers la session dans la Console, pour la suivre pendant qu’elle tourne
export function lienConsole(session: string, espace = process.env.CONSOLE_ESPACE ?? "default"): string {
  return `https://platform.claude.com/workspaces/${espace}/sessions/${session}`;
}

export interface Instruction {
  session: string;
  version: number;
  rapport: string;
  usage: BetaManagedAgentsSessionUsage;
  // La décision, le courrier et les justificatifs, téléchargés
  sorties: Sortie[];
  // Les évaluations du correcteur, dans l’ordre, quand la session a un objectif
  evaluations: Evaluation[];
}

// Une évaluation du correcteur : son numéro (à partir de 1), son verdict et
// son explication
export interface Evaluation {
  numero: number;
  resultat: string;
  explication: string;
}

export interface OptionsInstruction {
  // La version de l’agent à épingler ; la dernière sinon
  version?: number;
  // Le secret qui signe le jeton du serveur MCP (MCP_KALYO_SHOP_SECRET)
  secret?: string;
  // Où ranger les sorties de l’agent : sorties/<dossier>/ par défaut
  rangerDans?: string;
  // Le store de la mémoire du client (src/memoire.ts), monté dans le bac à
  // sable de la session ; sans lui, la session part sans mémoire
  memoire?: { id: string };
  // L’objectif de la session et sa grille (src/grille.ts) : un correcteur
  // juge les sorties, et l’agent reprend tant qu’un critère manque
  objectif?: BetaManagedAgentsUserDefineOutcomeEventParams;
  // La réponse du conseiller à un appel qui attend son accord ; sans
  // conseiller pour répondre, l’appel est refusé
  accorder?: (appel: AppelEnAttente) => Promise<boolean>;
  // Le plafond de la session, en cents, au prix public : BUDGET_DOSSIER par
  // défaut
  budget?: number;
  // Le nouveau plafond quand la session atteint le sien, en cents ; rien pour
  // la laisser au repos
  relever?: (etat: EtatBudget) => Promise<number | undefined>;
  afficher?: (texte: string) => void;
}

// Le plafond d’une instruction : 1 $ au prix public, jetons et exécution
// compris. Une instruction en coûte quelques dizaines de cents
export const BUDGET_DOSSIER = 100;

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
const ko = (octets: number) => `${(octets / 1024).toFixed(1).replace(".", ",")} Ko`;

// Instruit un dossier dans une nouvelle session : sur la dernière version de
// l’agent, ou sur celle qu’on épingle
export async function instruire(
  client: Anthropic,
  ids: Identifiants,
  dossier: Dossier,
  {
    version,
    secret,
    rangerDans = join("sorties", dossier.id),
    accorder = async () => false,
    budget = BUDGET_DOSSIER,
    relever = async () => undefined,
    memoire,
    objectif,
    afficher = (texte: string) => void process.stdout.write(texte),
  }: OptionsInstruction = {},
): Promise<Instruction> {
  // L’adresse du serveur MCP, lue sur l’agent : le coffre ne donne le jeton
  // qu’au serveur dont l’adresse correspond
  const agent = await client.beta.agents.retrieve(ids.agent, version ? { version } : {});
  const serveur = agent.mcp_servers.find((declare) => declare.name === SERVEUR_MCP)?.url;
  if (serveur && !secret) throw new Error("MCP_KALYO_SHOP_SECRET manque dans .env : il signe le jeton du serveur MCP");

  const fichiers = await televerserDossier(client, dossier);
  afficher(`${fichiers.length} fichiers téléversés, montés sous ${RACINE_MONTAGE}/dossier/\n`);
  let coffre: string | undefined;
  try {
    if (serveur && secret) {
      coffre = (await ouvrirCoffre(client, dossier, serveur, jetonDuDossier(dossier, secret))).coffre.id;
      afficher(`Coffre ${coffre} : le jeton de ${dossier.client} pour le serveur MCP ${SERVEUR_MCP}\n`);
    }
    const session = await client.beta.sessions.create({
      agent: version ? { type: "agent", id: ids.agent, version } : ids.agent,
      environment_id: ids.environnement,
      title: `Réclamation ${dossier.id}`,
      metadata: { boutique: dossier.boutique, client: dossier.client, commande: dossier.commande },
      // Les fichiers du dossier, puis la mémoire du client : un store ne
      // s’attache qu’à la création de la session
      resources: [
        ...fichiers.map(({ id, montage }) => ({ type: "file" as const, file_id: id, mount_path: montage })),
        ...(memoire ? [ressourceMemoire(memoire, dossier)] : []),
      ],
      ...(coffre && { vault_ids: [coffre] }),
      // Le plafond ne se pose qu’à la création ; il se relève ensuite
      budget: budgetEnCents(budget),
    });
    afficher(`Session ${session.id} · ${session.agent.name}, version ${session.agent.version} · budget ${dollars(budget)}\n`);
    // Où la session a monté la mémoire : l’API donne le chemin, on ne le
    // reconstruit pas
    for (const ressource of session.resources) {
      if (ressource.type === "memory_store") afficher(`Mémoire montée sous ${ressource.mount_path} (${ressource.access === "read_only" ? "lecture seule" : "lecture et écriture"})\n`);
    }
    // Les Skills de l’agent, épinglées sur leur version : la session n’en
    // voit d’abord que le nom et la description
    if (agent.skills?.length) afficher(`Skills : ${agent.skills.map(({ skill_id, version }) => `${skill_id} (version ${version})`).join(", ")}\n`);
    // Les sous-agents que l’agent peut appeler, chacun sur la version que
    // l’agent a épinglée, avec son modèle
    for (const sousAgent of await sousAgents(client, agent)) afficher(`Sous-agent : ${sousAgent}\n`);
    afficher(`${lienConsole(session.id)}\n\n`);

    // Le flux s’ouvre avant l’envoi : il ne livre que ce qui arrive après
    const flux = await client.beta.sessions.events.stream(session.id);
    // Le dossier, puis l’objectif : l’agent instruit, puis le correcteur juge
    await client.beta.sessions.events.send(session.id, { events: [messageDuDossier(dossier), ...(objectif ? [objectif] : [])] });

    const messages: string[] = [];
    const enAttente = new Map<string, AppelEnAttente>();
    // Les appels déjà tranchés : la session peut repasser au repos sur les mêmes
    // appels, le temps que ses autres outils finissent
    const tranches = new Set<string>();
    const etat: EtatBudget = { depense: 0, plafond: budget };
    const evaluations: Evaluation[] = [];
    let auPlafond = false;
    for await (const evenement of flux) {
      if (evenement.type === "agent.message") {
        const texte = evenement.content.map((bloc) => (bloc.type === "text" ? bloc.text : "")).join("");
        messages.push(texte);
        afficher(`${texte}\n\n`);
      } else if (evenement.type === "agent.tool_use" || evenement.type === "agent.mcp_tool_use") {
        const nom = evenement.type === "agent.mcp_tool_use" ? `${evenement.name} (${evenement.mcp_server_name})` : evenement.name;
        afficher(`${resumerAppel(nom, evenement.input, resumerPermission(evenement))}\n`);
        if (evenement.evaluated_permission === "ask") enAttente.set(evenement.id, { id: evenement.id, nom, entree: evenement.input });
      } else if (evenement.type === "agent.thread_message_sent") {
        // Le flux principal ne montre des sous-agents que leurs échanges avec
        // l’agent : la tâche confiée, puis le rapport rendu
        afficher(`[→ ${evenement.to_agent_name ?? "sous-agent"} : ${extrait(evenement.content)}]\n`);
      } else if (evenement.type === "agent.thread_message_received") {
        afficher(`[← ${evenement.from_agent_name ?? "sous-agent"} : ${extrait(evenement.content)}]\n`);
      } else if (evenement.type === "span.outcome_evaluation_start") {
        afficher(`[correcteur : évaluation ${evenement.iteration + 1}, contre la grille]\n`);
      } else if (evenement.type === "span.outcome_evaluation_end") {
        const evaluation = { numero: evenement.iteration + 1, resultat: evenement.result, explication: evenement.explanation };
        evaluations.push(evaluation);
        afficher(`[correcteur : évaluation ${evaluation.numero}, ${resultatEnFrancais(evaluation.resultat)}]\n${evaluation.explication.trim().replace(/^/gm, "  │ ")}\n\n`);
      } else if (evenement.type === "session.error") {
        // Un serveur MCP injoignable ou un jeton refusé n’arrêtent pas la
        // session : l’agent continue sans ses outils
        afficher(`[erreur ${evenement.error.type} : ${evenement.error.message}]\n`);
      } else if (evenement.type === "session.usage") {
        // La dépense de la session au prix public, relevée avant chaque repos
        if (evenement.usage.list_cost) {
          etat.depense = Number(evenement.usage.list_cost.amount);
          afficher(`[dépense : ${dollars(etat.depense)} sur ${dollars(etat.plafond)}]\n`);
        }
      } else if (evenement.type === "session.status_idle") {
        const arret = evenement.stop_reason;
        if (arret.type === "requires_action") {
          // Des appels attendent un accord : le conseiller répond à chacun, et
          // la session repart une fois tous tranchés, sur le même flux
          const aTrancher = arret.event_ids.filter((id) => !tranches.has(id));
          if (aTrancher.length === 0) continue;
          const reponses: BetaManagedAgentsUserToolConfirmationEventParams[] = [];
          for (const id of aTrancher) {
            tranches.add(id);
            const appel = enAttente.get(id);
            const accorde = appel ? await accorder(appel) : false;
            afficher(`[conseiller : ${accorde ? "accordé" : "refusé"}]\n`);
            reponses.push(
              accorde
                ? { type: "user.tool_confirmation", tool_use_id: id, result: "allow" }
                : { type: "user.tool_confirmation", tool_use_id: id, result: "deny", deny_message: REFUS_CONSEILLER },
            );
          }
          await client.beta.sessions.events.send(session.id, { events: reponses });
        } else if (arret.type === "budget_reached") {
          // Le plafond est atteint : la session attend au repos, son bac à
          // sable et son historique gardés. Le relever la fait repartir
          const nouveau = await relever({ ...etat });
          if (!nouveau) {
            afficher(`[budget atteint : ${dollars(etat.depense)} sur ${dollars(etat.plafond)}, la session reste au repos]\n`);
            auPlafond = true;
            break;
          }
          await client.beta.sessions.update(session.id, { budget: budgetEnCents(nouveau) });
          etat.plafond = nouveau;
          afficher(`[budget relevé à ${dollars(nouveau)}]\n`);
        } else {
          // Avec un objectif, un repos avant la dernière évaluation ne met pas
          // fin à l’instruction : on attend tant que la session dit le
          // correcteur au travail
          if (objectif && !evaluations.some(({ resultat }) => evaluationFinale(resultat))) {
            const { outcome_evaluations: enCours } = await client.beta.sessions.retrieve(session.id);
            if (enCours.some(({ result }) => ["pending", "running", "evaluating"].includes(result))) continue;
          }
          // Le travail est fini (end_turn), refusé ou à court de reprises
          break;
        }
      } else if (evenement.type === "session.status_terminated") {
        break;
      }
    }

    // L’usage de la session : jetons, temps actif et coût au prix public
    const fin = await client.beta.sessions.retrieve(session.id);

    // Ce que l’agent a écrit dans /mnt/session/outputs/, téléchargé. Arrêtée à
    // son plafond, la session n’écrira pas la décision : on prend ce qui est là
    const sorties = await recupererSorties(client, session.id, rangerDans, auPlafond ? { essais: 1 } : {});
    afficher(sorties.length ? `Sorties dans ${rangerDans}/ :\n` : "Aucune sortie : la session n’a rien écrit dans ses sorties\n");
    for (const sortie of sorties) afficher(`  ${sortie.nom} · ${ko(sortie.taille)}\n`);
    const derniere = evaluations.at(-1);
    if (derniere) afficher(`Correcteur : ${resultatEnFrancais(derniere.resultat)} à l’évaluation ${derniere.numero}\n`);
    return { session: session.id, version: session.agent.version, rapport: messages.join("\n\n"), usage: fin.usage, sorties, evaluations };
  } finally {
    // Le coffre archivé efface le jeton ; les originaux des fichiers ne servent
    // plus, la session garde sa propre copie
    if (coffre) await fermerCoffre(client, coffre);
    for (const { id } of fichiers) await client.files.delete(id);
  }
}

// Le bilan d’une session, en une ligne
export function resumerUsage(usage: BetaManagedAgentsSessionUsage): string {
  const cout = usage.list_cost ? dollars(Number(usage.list_cost.amount)) : "inconnu";
  const cache = (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation?.ephemeral_5m_input_tokens ?? 0) + (usage.cache_creation?.ephemeral_1h_input_tokens ?? 0);
  return [
    `temps actif ${Math.round(usage.active_seconds ?? 0)} s`,
    `${usage.input_tokens ?? 0} jetons en entrée (+ ${cache} en cache)`,
    `${usage.output_tokens ?? 0} en sortie`,
    `coût ${cout} (jetons et exécution, au prix public)`,
  ].join(" · ");
}

// Ce qui change d’une version de l’agent à la suivante : les champs de sa
// configuration, puis les lignes du prompt système ajoutées (+) ou retirées (-)
const CHAMPS = ["name", "description", "model", "tools", "mcp_servers", "skills", "metadata"] as const;

export function comparerVersions(avant: BetaManagedAgentsAgent, apres: BetaManagedAgentsAgent): string[] {
  const champs = CHAMPS.filter((champ) => JSON.stringify(avant[champ]) !== JSON.stringify(apres[champ]));
  const lignesAvant = (avant.system ?? "").split("\n");
  const lignesApres = (apres.system ?? "").split("\n");
  return [
    ...champs.map((champ) => `${champ} modifié`),
    ...lignesApres.filter((ligne) => ligne.trim() && !lignesAvant.includes(ligne)).map((ligne) => `+ ${ligne}`),
    ...lignesAvant.filter((ligne) => ligne.trim() && !lignesApres.includes(ligne)).map((ligne) => `- ${ligne}`),
  ];
}
