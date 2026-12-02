import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type Anthropic from "@anthropic-ai/sdk";

// Les conversations vivent côté serveur, dans une base SQLite : un fichier dans
// donnees/, que .gitignore exclut du dépôt (ce sont les messages des clients).
mkdirSync("donnees", { recursive: true });
const base = new DatabaseSync("donnees/iris.sqlite");

// Une ligne par message. Une conversation, ce sont les messages d’un client
// dans une boutique, dans l’ordre où ils ont été écrits.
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
`);

// La conversation d’un client, prête à être envoyée dans messages
export function lireConversation(boutique: string, client: string): Anthropic.MessageParam[] {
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
