import { appendFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type Anthropic from "@anthropic-ai/sdk";
import { pseudonyme } from "./pseudonyme.ts";
import { chargerDossier, dossiersOuverts, listerDossiers } from "./reclamations.ts";

// Les données d’un client, chez Anthropic et chez Kalyo : les retrouver toutes
// (inventaire), les effacer quand il le demande (effacer), et ne pas garder
// au-delà de la règle de Kalyo ce qui ne sert plus (purger).
//
// Chez Anthropic, un client laisse :
//   - les sessions d’Iris Réclamations ouvertes pour ses dossiers (métadonnées
//     boutique et client), archivées comprises ;
//   - les fichiers téléversés pour ses dossiers, quand une instruction s’est
//     arrêtée avant de les supprimer (le registre du back-office garde leurs ID) ;
//   - les coffres de ses dossiers (métadonnées boutique et client) ;
//   - le store de sa mémoire (historique-<boutique>-<client>) ;
//   - dans la file de nuit, les mémoires de ses dossiers et leurs versions.
// Chez Kalyo : sa conversation, ses transmissions et sa compaction
// (donnees/iris.sqlite), le registre de ses réclamations, les dossiers que le
// chat a ouverts pour lui (donnees/reclamations/) et les sorties d’Iris
// Réclamations (sorties/<dossier>/).

// Combien de temps Anthropic garde chaque ressource, selon la documentation
// du 10/12/2026
export const CONSERVATION = {
  // managed-agents/secure-deployment-monitoring, « Monitor sessions and review
  // retention »
  session: "historique gardé jusqu’à la suppression de la session, archivée ou non ; bac à sable gardé 30 jours après sa création",
  // managed-agents/sessions, « Deleting a session » : les fichiers propres à
  // une session (copies des fichiers montés, fichiers qu’elle produit) partent
  // avec son système de fichiers
  fichierDeSession: "partent avec la session",
  // build-with-claude/files, « File lifecycle »
  fichier: "gardé jusqu’à sa suppression ou son expires_at",
  // managed-agents/vaults, « Archive a vault »
  coffre: "secrets purgés à l’archivage ; le coffre reste jusqu’à sa suppression",
  // managed-agents/memory : un store supprimé emporte ses mémoires et leurs versions
  store: "mémoires gardées jusqu’à leur suppression, ou celle du store avec leurs versions",
  // managed-agents/memory, « Memory versions » : « Versions are retained for
  // 30 days after they are written; however, the recent versions of a live
  // memory are always kept regardless of age »
  memoire: "gardée jusqu’à sa suppression ; ses versions passées 30 jours après leur écriture, et restent après la suppression de la mémoire",
  local: "chez Kalyo, jusqu’à son effacement",
} as const;

// La conservation de Kalyo : une session archivée est supprimée 90 jours après
// son archivage (npm run rgpd -- purger)
export const CONSERVATION_SESSIONS_JOURS = 90;

// Ce que dit la documentation d’une session qui tourne
// (managed-agents/session-operations, « Deleting a session »)
export const SESSION_EN_COURS =
  "A running session cannot be deleted; to delete one, send a user.interrupt event by itself and wait for the session to become idle.";

export interface Client {
  boutique: string;
  client: string;
}

export type Genre = "session" | "fichier" | "coffre" | "store" | "memoire" | "local";

// Une ressource qui porte des données du client
export interface Ressource {
  genre: Genre;
  // Son ID chez Anthropic, ou son chemin chez Kalyo
  id: string;
  detail: string;
  conservation: string;
  // Une session : son statut ; une mémoire : son store et ses versions
  statut?: string;
  store?: string;
  versions?: { id: string; operation: string; caviardee: boolean }[];
  // Une donnée locale : ce qui l’efface
  effacer?: () => number;
}

// Ce que l’effacement ne touche pas, et pourquoi
export interface Laisse {
  id: string;
  raison: string;
}

export interface Inventaire {
  client: Client;
  dossiers: string[];
  ressources: Ressource[];
  laisses: Laisse[];
}

export interface OptionsDonnees {
  // L’ID du store de la file de nuit (claude-lock.json) ; sans lui, la file
  // n’est pas lue
  fileDeNuit?: string;
  // La base SQLite de Kalyo, le dossier des sorties et le journal des
  // effacements
  base?: string;
  sorties?: string;
  journal?: string;
}

const BASE = join("donnees", "iris.sqlite");
const SORTIES = "sorties";
export const JOURNAL = join("donnees", "effacements.jsonl");

// Les dossiers du client : ceux du dépôt et ceux que le chat a ouverts
export function dossiersDuClient({ boutique, client }: Client) {
  return listerDossiers()
    .map(chargerDossier)
    .filter((dossier) => dossier.boutique === boutique && dossier.client === client)
    .map((dossier) => ({ id: dossier.id, ouvertParLeChat: existsSync(join(dossiersOuverts(), `${dossier.id}.json`)) }));
}

const metadonneesDu = (metadata: Record<string, string> | null | undefined, { boutique, client }: Client) =>
  metadata?.boutique === boutique && metadata?.client === client;

const date = (iso: string) => new Date(iso).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "medium" });

// Une table de la base, si elle existe : la base est créée par le premier
// module qui l’ouvre, avec ses seules tables
function compter(base: DatabaseSync, table: string, condition: string, valeurs: string[]): number {
  const existe = base.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!existe) return 0;
  return Number((base.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${condition}`).get(...valeurs) as { n: number }).n);
}

// Les données locales du client, chacune avec ce qui l’efface
function donneesLocales(cible: Client, dossiers: { id: string; ouvertParLeChat: boolean }[], options: OptionsDonnees) {
  const { boutique, client } = cible;
  const ressources: Ressource[] = [];
  const laisses: Laisse[] = [];
  const cheminBase = options.base ?? BASE;
  if (existsSync(cheminBase)) {
    const base = new DatabaseSync(cheminBase);
    const parClient = "boutique = ? AND client = ?";
    for (const [table, un, plusieurs] of [
      ["messages", "message de sa conversation", "messages de sa conversation"],
      ["compactions", "compaction de sa conversation", "compactions de sa conversation"],
      ["transmissions", "transmission à un conseiller", "transmissions à un conseiller"],
    ] as const) {
      const nombre = compter(base, table, parClient, [boutique, client]);
      if (nombre) {
        ressources.push({
          genre: "local",
          id: `${cheminBase} · ${table}`,
          detail: `${nombre} ${nombre > 1 ? plusieurs : un}`,
          conservation: CONSERVATION.local,
          effacer: () => Number(base.prepare(`DELETE FROM ${table} WHERE ${parClient}`).run(boutique, client).changes),
        });
      }
    }
    for (const { id } of dossiers) {
      if (compter(base, "reclamations", "dossier = ?", [id])) {
        ressources.push({
          genre: "local",
          id: `${cheminBase} · reclamations`,
          detail: `le dossier ${id} au registre du back-office`,
          conservation: CONSERVATION.local,
          effacer: () => Number(base.prepare("DELETE FROM reclamations WHERE dossier = ?").run(id).changes),
        });
      }
      // Un remboursement est une écriture de paiement de la boutique : il ne
      // porte ni message ni pièce du client, et l’effacement n’y touche pas.
      // L’inventaire le montre, la boutique en décide
      if (compter(base, "remboursements", "dossier = ?", [id])) {
        laisses.push({ id: `${cheminBase} · remboursements · ${id}`, raison: "écriture de paiement de la boutique, à traiter par elle" });
      }
    }
  }
  for (const { id, ouvertParLeChat } of dossiers) {
    const sorties = join(options.sorties ?? SORTIES, id);
    if (existsSync(sorties)) {
      ressources.push({
        genre: "local",
        id: `${sorties}/`,
        detail: `les sorties d’Iris Réclamations pour ${id}`,
        conservation: CONSERVATION.local,
        effacer: () => (rmSync(sorties, { recursive: true, force: true }), 1),
      });
    }
    // Le dossier que le chat a ouvert, et ses pièces jointes. Ceux du dépôt
    // (reclamations/) sont le jeu d’essai du projet : on ne les efface pas
    if (ouvertParLeChat) {
      const fiche = join(dossiersOuverts(), `${id}.json`);
      const pieces = join(dossiersOuverts(), id);
      ressources.push({
        genre: "local",
        id: fiche,
        detail: `le dossier ${id}, ouvert par le chat, et ses pièces jointes`,
        conservation: CONSERVATION.local,
        effacer: () => (rmSync(fiche, { force: true }), rmSync(pieces, { recursive: true, force: true }), 1),
      });
    } else {
      laisses.push({ id: `reclamations/${id}.json`, raison: "dossier du jeu d’essai du dépôt" });
    }
  }
  return { ressources, laisses };
}

// Les ID des fichiers que le back-office a téléversés pour ces dossiers : le
// registre les garde jusqu’à la fin de l’instruction. Un fichier n’a ni
// métadonnées ni propriétaire : son nom (cgv.md, photo.jpg) ne dit pas à quel
// client il appartient, seul le registre le sait
function fichiersDuRegistre(dossiers: string[], options: OptionsDonnees): Set<string> {
  const cheminBase = options.base ?? BASE;
  const ids = new Set<string>();
  if (!existsSync(cheminBase)) return ids;
  const base = new DatabaseSync(cheminBase);
  if (!compter(base, "reclamations", "1 = 1", [])) return ids;
  for (const dossier of dossiers) {
    const ligne = base.prepare("SELECT fichiers FROM reclamations WHERE dossier = ?").get(dossier) as { fichiers: string } | undefined;
    for (const id of JSON.parse(ligne?.fichiers ?? "[]") as string[]) ids.add(id);
  }
  return ids;
}

// Toutes les ressources qui portent des données du client, chez Anthropic et
// chez Kalyo. Rien n’est modifié
export async function inventaire(anthropic: Anthropic, cible: Client, options: OptionsDonnees = {}): Promise<Inventaire> {
  const dossiers = dossiersDuClient(cible);
  const ids = new Set(dossiers.map(({ id }) => id));
  const ressources: Ressource[] = [];
  const laisses: Laisse[] = [];

  // Les sessions de ses dossiers, archivées comprises, et leurs fichiers
  // propres (copies des fichiers montés, fichiers produits), qui partent avec
  // elles
  for await (const session of anthropic.beta.sessions.list({ include_archived: true })) {
    if (!metadonneesDu(session.metadata, cible)) continue;
    const etat = session.archived_at ? `archivée le ${date(session.archived_at)}` : session.status;
    ressources.push({ genre: "session", id: session.id, detail: `${session.title ?? "sans titre"}, ${etat}`, conservation: CONSERVATION.session, statut: session.status });
    let produits = 0;
    for await (const _fichier of anthropic.beta.files.list({ scope_id: session.id, betas: ["managed-agents-2026-04-01"] })) produits += 1;
    if (produits) {
      laisses.push({ id: `fichiers de ${session.id} (${produits})`, raison: CONSERVATION.fichierDeSession });
    }
  }

  // Les fichiers téléversés pour ses dossiers, s’ils sont encore là
  const duRegistre = fichiersDuRegistre([...ids], options);
  if (duRegistre.size) {
    for await (const fichier of anthropic.files.list()) {
      if (!duRegistre.has(fichier.id)) continue;
      const expire = fichier.expires_at ? `, expire le ${date(fichier.expires_at)}` : "";
      ressources.push({ genre: "fichier", id: fichier.id, detail: `${fichier.filename}${expire}`, conservation: CONSERVATION.fichier });
    }
  }

  // Ses coffres, archivés compris
  for await (const coffre of anthropic.beta.vaults.list({ include_archived: true })) {
    if (!metadonneesDu(coffre.metadata, cible)) continue;
    const etat = coffre.archived_at ? `archivé le ${date(coffre.archived_at)}` : "actif";
    ressources.push({ genre: "coffre", id: coffre.id, detail: `${coffre.display_name}, ${etat}`, conservation: CONSERVATION.coffre });
  }

  // Le store de sa mémoire (src/memoire.ts), archivé ou non
  for await (const store of anthropic.beta.memoryStores.list({ include_archived: true })) {
    if (!metadonneesDu(store.metadata, cible)) continue;
    ressources.push({ genre: "store", id: store.id, detail: store.name, conservation: CONSERVATION.store });
  }

  // Dans la file de nuit : les dossiers déposés et les décisions de la nuit,
  // avec leurs versions passées
  if (options.fileDeNuit) {
    const file = options.fileDeNuit;
    for (const prefixe of ["/a-instruire/", "/instruites/"]) {
      for await (const memoire of anthropic.beta.memoryStores.memories.list(file, { path_prefix: prefixe })) {
        if (memoire.type !== "memory" || !ids.has(basename(memoire.path, ".md"))) continue;
        const versions = [];
        for await (const version of anthropic.beta.memoryStores.memoryVersions.list(file, { memory_id: memoire.id })) {
          versions.push({ id: version.id, operation: version.operation, caviardee: Boolean(version.redacted_at) });
        }
        ressources.push({
          genre: "memoire",
          id: memoire.id,
          detail: `${memoire.path}, ${versions.length} version${versions.length > 1 ? "s" : ""}`,
          conservation: CONSERVATION.memoire,
          store: file,
          versions,
        });
      }
    }
    // La session d’une nuit instruit les dossiers de plusieurs clients : on ne
    // la supprime pas pour un seul. Elle suit la conservation de Kalyo (purger)
    if (ressources.some(({ genre }) => genre === "memoire")) {
      for await (const session of anthropic.beta.sessions.list({ memory_store_id: file, include_archived: true })) {
        laisses.push({ id: session.id, raison: `session de nuit, partagée par plusieurs clients : supprimée par purger, ${CONSERVATION_SESSIONS_JOURS} jours après son archivage` });
      }
    }
  }

  const locales = donneesLocales(cible, dossiers, options);
  return { client: cible, dossiers: [...ids], ressources: [...ressources, ...locales.ressources], laisses: [...laisses, ...locales.laisses] };
}

// Ce qu’un effacement a fait, par genre, et ce qui a résisté
export interface Effacement {
  inventaire: Inventaire;
  confirme: boolean;
  supprimes: Record<Genre, number>;
  versionsCaviardees: number;
  refus: { id: string; raison: string }[];
}

// Efface les données du client. À blanc par défaut : rien n’est supprimé,
// l’inventaire dit ce qui le serait. Avec confirmer, dans cet ordre : les
// sessions, les fichiers, les coffres, le store du client, les mémoires de ses
// dossiers dans la file de nuit puis leurs versions passées, enfin les données
// locales. Une ligne entre au journal : la date, le pseudonyme du client et
// les nombres, sans aucune donnée personnelle
export async function effacer(anthropic: Anthropic, cible: Client, { confirmer = false, ...options }: OptionsDonnees & { confirmer?: boolean } = {}): Promise<Effacement> {
  const lu = await inventaire(anthropic, cible, options);
  const supprimes: Record<Genre, number> = { session: 0, fichier: 0, coffre: 0, store: 0, memoire: 0, local: 0 };
  const resultat: Effacement = { inventaire: lu, confirme: confirmer, supprimes, versionsCaviardees: 0, refus: [] };

  // Une session qui tourne ne se supprime pas : à blanc, on le signale ; pour
  // de bon, on refuse tout, avant de toucher à quoi que ce soit
  const enCours = lu.ressources.filter(({ genre, statut }) => genre === "session" && statut === "running");
  for (const { id } of enCours) resultat.refus.push({ id, raison: SESSION_EN_COURS });
  if (!confirmer) return resultat;
  if (enCours.length) throw new Error(`${enCours.map(({ id }) => id).join(", ")} : ${SESSION_EN_COURS}`);

  const de = (genre: Genre) => lu.ressources.filter((ressource) => ressource.genre === genre);
  for (const { id } of de("session")) {
    await anthropic.beta.sessions.delete(id);
    supprimes.session += 1;
  }
  for (const { id } of de("fichier")) {
    await anthropic.files.delete(id);
    supprimes.fichier += 1;
  }
  for (const { id } of de("coffre")) {
    await anthropic.beta.vaults.delete(id);
    supprimes.coffre += 1;
  }
  for (const { id } of de("store")) {
    await anthropic.beta.memoryStores.delete(id);
    supprimes.store += 1;
  }
  // Une mémoire supprimée garde ses versions dans le store. Les versions ont
  // été lues avant : on supprime la mémoire, puis on caviarde chaque version
  // qui avait un contenu. La tête d’une mémoire vivante ne se caviarde pas ;
  // une fois la mémoire supprimée, elle n’est plus la tête
  for (const { id, store, versions = [] } of de("memoire")) {
    if (!store) continue;
    await anthropic.beta.memoryStores.memories.delete(id, { memory_store_id: store });
    supprimes.memoire += 1;
    for (const version of versions) {
      if (version.caviardee || version.operation === "deleted") continue;
      try {
        await anthropic.beta.memoryStores.memoryVersions.redact(version.id, { memory_store_id: store });
        resultat.versionsCaviardees += 1;
      } catch (erreur) {
        resultat.refus.push({ id: version.id, raison: (erreur as Error).message });
      }
    }
  }
  for (const ressource of de("local")) {
    ressource.effacer?.();
    supprimes.local += 1;
  }

  const journal = options.journal ?? JOURNAL;
  mkdirSync(dirname(journal), { recursive: true });
  const ligne = { le: new Date().toISOString(), client: pseudonyme(cible.boutique, cible.client), ...supprimes, versions_caviardees: resultat.versionsCaviardees, refus: resultat.refus.length };
  appendFileSync(journal, `${JSON.stringify(ligne)}\n`);
  return resultat;
}

// La conservation de Kalyo : les sessions archivées depuis plus de
// CONSERVATION_SESSIONS_JOURS jours sont supprimées. À blanc par défaut
export async function purger(
  anthropic: Anthropic,
  { avant = new Date(Date.now() - CONSERVATION_SESSIONS_JOURS * 24 * 3600 * 1000), confirmer = false }: { avant?: Date; confirmer?: boolean } = {},
) {
  const anciennes = [];
  for await (const session of anthropic.beta.sessions.list({ include_archived: true })) {
    if (session.archived_at && new Date(session.archived_at) < avant) anciennes.push(session);
  }
  if (confirmer) for (const session of anciennes) await anthropic.beta.sessions.delete(session.id);
  return { avant, sessions: anciennes, confirme: confirmer };
}
