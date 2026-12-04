import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { ajouterEnTete, blocPdf } from "./documents.ts";

// Les formats acceptés : les quatre formats d’image que Claude lit, et le PDF
export const TYPES_PIECES = ["image/jpeg", "image/png", "image/gif", "image/webp", "application/pdf"] as const;
export type TypePiece = (typeof TYPES_PIECES)[number];
const EXTENSIONS: Record<string, TypePiece> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
};

// 5 Mo par fichier : une photo de téléphone y tient, la requête reste légère
export const TAILLE_MAX_PIECE = 5 * 1024 * 1024;

// Une pièce jointe envoyée par le client avec son message, encodée en base64
export interface Piece {
  nom: string;
  type: TypePiece;
  donnees: string;
}

// Lit une pièce jointe sur le disque, depuis le terminal
export function lirePiece(chemin: string): Piece {
  const type = EXTENSIONS[extname(chemin).toLowerCase()];
  if (!type) throw new Error(`${chemin} : format non accepté (${Object.keys(EXTENSIONS).join(", ")})`);
  return { nom: basename(chemin), type, donnees: readFileSync(chemin).toString("base64") };
}

// Un PDF devient un bloc document, une image un bloc image
export function blocPiece(piece: Piece): Anthropic.ContentBlockParam {
  if (piece.type === "application/pdf") return blocPdf(piece.donnees, piece.nom);
  return { type: "image", source: { type: "base64", media_type: piece.type, data: piece.donnees } };
}

// La pièce jointe passe dans le dernier message, avant la question du client
export function avecPiece(
  piece: Piece | undefined,
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  const question = messages.at(-1);
  if (!piece || !question) return messages;
  return [...messages.slice(0, -1), ajouterEnTete([blocPiece(piece)], question)];
}

// La base ne garde que le texte de la conversation : la pièce jointe y laisse
// une mention, et ne sera plus envoyée aux questions suivantes
export function texteAvecPiece(question: string, piece: Piece | undefined): string {
  return piece ? `${question}\n[Pièce jointe : ${piece.nom}]` : question;
}
