import { createReadStream, readFileSync } from "node:fs";
import { basename } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsAgent } from "@anthropic-ai/sdk/resources/beta/agents/agents";
import type { BetaManagedAgentsUserMessageEventParams } from "@anthropic-ai/sdk/resources/beta/sessions/events";
import type { BetaManagedAgentsSessionUsage } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";
import { z } from "zod";
import { chargerBoutique } from "./prompt.ts";
import type { Dossier } from "./reclamations.ts";

// Les deux fichiers qu’ant apply synchronise : leurs chemins sont les clés de
// claude-lock.json
export const FICHIER_AGENT = "./agents/iris-reclamations.md";
export const FICHIER_ENVIRONNEMENT = "./environments/reclamations.yaml";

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

// Un appel d’outil en une ligne : son nom, puis son premier argument texte (la
// commande de bash, le chemin de read, le motif de grep), coupé à 100 signes
export function resumerAppel(nom: string, entree: Record<string, unknown>): string {
  const argument = Object.values(entree).find((valeur) => typeof valeur === "string");
  if (typeof argument !== "string") return `[outil : ${nom}]`;
  const ligne = argument.replace(/\s+/g, " ").trim();
  return `[outil : ${nom} · ${ligne.length > 100 ? `${ligne.slice(0, 99)}…` : ligne}]`;
}

// Le lien vers la session dans la Console, pour la suivre pendant qu’elle tourne
export function lienConsole(session: string, espace = process.env.CONSOLE_ESPACE ?? "default"): string {
  return `https://platform.claude.com/workspaces/${espace}/sessions/${session}`;
}

export interface Instruction {
  session: string;
  version: number;
  rapport: string;
  usage: BetaManagedAgentsSessionUsage;
}

// Instruit un dossier dans une nouvelle session : sur la dernière version de
// l’agent, ou sur celle qu’on épingle
export async function instruire(
  client: Anthropic,
  ids: Identifiants,
  dossier: Dossier,
  { version, afficher = (texte: string) => void process.stdout.write(texte) }: { version?: number; afficher?: (texte: string) => void } = {},
): Promise<Instruction> {
  const fichiers = await televerserDossier(client, dossier);
  afficher(`${fichiers.length} fichiers téléversés, montés sous ${RACINE_MONTAGE}/dossier/\n`);
  try {
    const session = await client.beta.sessions.create({
      agent: version ? { type: "agent", id: ids.agent, version } : ids.agent,
      environment_id: ids.environnement,
      title: `Réclamation ${dossier.commande}`,
      metadata: { boutique: dossier.boutique, client: dossier.client, commande: dossier.commande },
      resources: fichiers.map(({ id, montage }) => ({ type: "file", file_id: id, mount_path: montage })),
    });
    afficher(`Session ${session.id} · ${session.agent.name}, version ${session.agent.version}\n`);
    afficher(`${lienConsole(session.id)}\n\n`);

    // Le flux s’ouvre avant l’envoi : il ne livre que ce qui arrive après
    const flux = await client.beta.sessions.events.stream(session.id);
    await client.beta.sessions.events.send(session.id, { events: [messageDuDossier(dossier)] });

    const messages: string[] = [];
    for await (const evenement of flux) {
      if (evenement.type === "agent.message") {
        const texte = evenement.content.map((bloc) => (bloc.type === "text" ? bloc.text : "")).join("");
        messages.push(texte);
        afficher(`${texte}\n\n`);
      } else if (evenement.type === "agent.tool_use") {
        afficher(`${resumerAppel(evenement.name, evenement.input)}\n`);
      } else if (evenement.type === "session.error") {
        afficher(`[erreur : ${evenement.error.message}]\n`);
      } else if (evenement.type === "session.status_idle") {
        // Au repos : le travail est fini, ou l’agent attend un accord
        if (evenement.stop_reason.type === "requires_action") {
          afficher("[L’agent attend un accord : la session reste ouverte dans la Console]\n");
        }
        break;
      } else if (evenement.type === "session.status_terminated") {
        break;
      }
    }

    // L’usage de la session : jetons, temps actif et coût au prix public
    const fin = await client.beta.sessions.retrieve(session.id);
    return { session: session.id, version: session.agent.version, rapport: messages.join("\n\n"), usage: fin.usage };
  } finally {
    // Les originaux ne servent plus : la session garde sa propre copie
    for (const { id } of fichiers) await client.files.delete(id);
  }
}

// Le bilan d’une session, en une ligne
export function resumerUsage(usage: BetaManagedAgentsSessionUsage): string {
  const cout = usage.list_cost ? `${(Number(usage.list_cost.amount) / 100).toFixed(2)} $` : "inconnu";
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
