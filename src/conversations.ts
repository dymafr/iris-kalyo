import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type Anthropic from "@anthropic-ai/sdk";
import type { Tri } from "./tri.ts";

// Les conversations vivent côté serveur, dans une base SQLite : un fichier dans
// donnees/, que .gitignore exclut du dépôt (ce sont les messages des clients).
// IRIS_BASE en désigne une autre : le banc d’essai prend ":memory:", une base
// en mémoire, effacée à la fin du processus, pour ne rien écrire dans celle
// des vrais clients.
const fichierBase = process.env.IRIS_BASE ?? "donnees/iris.sqlite";
if (fichierBase !== ":memory:") mkdirSync(dirname(fichierBase), { recursive: true });
// timeout : un autre processus qui écrit (un test, le serveur) fait attendre
// jusqu’à 5 secondes au lieu d’échouer sur « database is locked »
export const base = new DatabaseSync(fichierBase, { timeout: 5000 });

// Une ligne par message. Une conversation, ce sont les messages d’un client
// dans une boutique, dans l’ordre où ils ont été écrits.
// Une conversation longue a aussi la compaction de ses premiers messages.
base.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    boutique TEXT NOT NULL,
    client TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    texte TEXT NOT NULL,
    cree_le TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS messages_par_conversation ON messages (boutique, client, id);
  CREATE TABLE IF NOT EXISTS compactions (
    boutique TEXT NOT NULL,
    client TEXT NOT NULL,
    bloc TEXT NOT NULL,
    messages INTEGER NOT NULL,
    PRIMARY KEY (boutique, client)
  );
  CREATE TABLE IF NOT EXISTS transmissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    boutique TEXT NOT NULL,
    client TEXT NOT NULL,
    intention TEXT NOT NULL,
    urgence TEXT NOT NULL,
    numero_commande TEXT,
    resume TEXT NOT NULL,
    cree_le TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Un message enregistré : son contenu est toujours du texte
export type MessageTexte = Anthropic.MessageParam & { content: string };

// La compaction des premiers messages d’une conversation : le bloc rendu par
// l’API, gardé tel quel (son résumé et sa signature), et combien de messages
// enregistrés il remplace
export interface Compaction {
  bloc: Anthropic.Beta.BetaCompactionBlockParam;
  messages: number;
}

// La conversation d’un client, prête à être envoyée dans messages
export function lireConversation(boutique: string, client: string): MessageTexte[] {
  const lignes = base
    .prepare("SELECT role, texte FROM messages WHERE boutique = ? AND client = ? ORDER BY id")
    .all(boutique, client) as { role: "user" | "assistant"; texte: string }[];
  return lignes.map((ligne) => ({ role: ligne.role, content: ligne.texte }));
}

// Enregistre un échange : le message du client et la réponse d’Iris, ensemble.
// Une seule requête : les deux lignes entrent dans la base, ou aucune.
export function enregistrerEchange(
  boutique: string,
  client: string,
  question: string,
  reponse: string,
): void {
  base
    .prepare(
      `INSERT INTO messages (boutique, client, role, texte)
       VALUES (?, ?, 'user', ?), (?, ?, 'assistant', ?)`,
    )
    .run(boutique, client, question, boutique, client, reponse);
}

// Oublie la conversation d’un client : ses messages et sa compaction. Le banc
// d’essai repart ainsi d’une conversation vide (ou de son seul contexte) pour
// chaque cas, dans sa base en mémoire
export function oublierConversation(boutique: string, client: string): void {
  base.prepare("DELETE FROM messages WHERE boutique = ? AND client = ?").run(boutique, client);
  base.prepare("DELETE FROM compactions WHERE boutique = ? AND client = ?").run(boutique, client);
}

export function lireCompaction(boutique: string, client: string): Compaction | undefined {
  const ligne = base
    .prepare("SELECT bloc, messages FROM compactions WHERE boutique = ? AND client = ?")
    .get(boutique, client) as { bloc: string; messages: number } | undefined;
  return ligne && { bloc: JSON.parse(ligne.bloc), messages: ligne.messages };
}

// Une nouvelle compaction remplace la précédente : son bloc résume déjà l’ancien.
// Le bloc est enregistré en JSON, tel que l’API l’a rendu : un bloc modifié serait refusé.
export function enregistrerCompaction(boutique: string, client: string, compaction: Compaction): void {
  base
    .prepare(
      `INSERT INTO compactions (boutique, client, bloc, messages) VALUES (?, ?, ?, ?)
       ON CONFLICT (boutique, client) DO UPDATE SET bloc = excluded.bloc, messages = excluded.messages`,
    )
    .run(boutique, client, JSON.stringify(compaction.bloc), compaction.messages);
}

// Une demande transmise à un conseiller, avec le tri qui la résume
export function enregistrerTransmission(boutique: string, client: string, tri: Tri): void {
  base
    .prepare(
      `INSERT INTO transmissions (boutique, client, intention, urgence, numero_commande, resume)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(boutique, client, tri.intention, tri.urgence, tri.numeroCommande, tri.resume);
}

// La file des conseillers d’une boutique : les plus urgentes d’abord
export function lireTransmissions(boutique: string) {
  return base
    .prepare(
      `SELECT cree_le, client, intention, urgence, numero_commande, resume FROM transmissions
       WHERE boutique = ?
       ORDER BY CASE urgence WHEN 'haute' THEN 0 WHEN 'normale' THEN 1 ELSE 2 END, id`,
    )
    .all(boutique) as {
    cree_le: string;
    client: string;
    intention: string;
    urgence: string;
    numero_commande: string | null;
    resume: string;
  }[];
}
