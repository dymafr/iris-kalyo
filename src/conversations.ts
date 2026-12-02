import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type Anthropic from "@anthropic-ai/sdk";

// Les conversations vivent côté serveur, dans une base SQLite : un fichier dans
// donnees/, que .gitignore exclut du dépôt (ce sont les messages des clients).
mkdirSync("donnees", { recursive: true });
const base = new DatabaseSync("donnees/iris.sqlite");

// Une ligne par message. Une conversation, ce sont les messages d’un client
// dans une boutique, dans l’ordre où ils ont été écrits.
// Une conversation longue a aussi un résumé de ses premiers messages.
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
  CREATE TABLE IF NOT EXISTS resumes (
    boutique TEXT NOT NULL,
    client TEXT NOT NULL,
    texte TEXT NOT NULL,
    messages INTEGER NOT NULL,
    PRIMARY KEY (boutique, client)
  );
`);

// Un message enregistré : son contenu est toujours du texte
export type MessageTexte = Anthropic.MessageParam & { content: string };

// Le résumé des premiers messages d’une conversation, et combien il en remplace
export interface Resume {
  texte: string;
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

export function lireResume(boutique: string, client: string): Resume | undefined {
  return base
    .prepare("SELECT texte, messages FROM resumes WHERE boutique = ? AND client = ?")
    .get(boutique, client) as Resume | undefined;
}

// Un nouveau résumé remplace le précédent : il le contient déjà
export function enregistrerResume(boutique: string, client: string, resume: Resume): void {
  base
    .prepare(
      `INSERT INTO resumes (boutique, client, texte, messages) VALUES (?, ?, ?, ?)
       ON CONFLICT (boutique, client) DO UPDATE SET texte = excluded.texte, messages = excluded.messages`,
    )
    .run(boutique, client, resume.texte, resume.messages);
}
