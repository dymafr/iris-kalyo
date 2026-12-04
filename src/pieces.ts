import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { ajouterEnTete, blocPdf } from "./documents.ts";

// Une pièce jointe envoyée par le client avec son message, encodée en base64
export interface Piece {
  nom: string;
  type: "application/pdf";
  donnees: string;
}

// Lit une pièce jointe sur le disque, depuis le terminal
export function lirePiece(chemin: string): Piece {
  if (!chemin.endsWith(".pdf")) throw new Error(`${chemin} : seuls les PDF sont acceptés`);
  return { nom: basename(chemin), type: "application/pdf", donnees: readFileSync(chemin).toString("base64") };
}

// La pièce jointe passe dans le dernier message, avant la question du client
export function avecPiece(
  piece: Piece | undefined,
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  const question = messages.at(-1);
  if (!piece || !question) return messages;
  return [...messages.slice(0, -1), ajouterEnTete([blocPdf(piece.donnees, piece.nom)], question)];
}

// La base ne garde que le texte de la conversation : la pièce jointe y laisse
// une mention, et ne sera plus envoyée aux questions suivantes
export function texteAvecPiece(question: string, piece: Piece | undefined): string {
  return piece ? `${question}\n[Pièce jointe : ${piece.nom}]` : question;
}
