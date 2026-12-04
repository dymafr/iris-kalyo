import { readFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import { chargerBoutique } from "./prompt.ts";

// Un document de la boutique, qu’Iris consulte pour répondre
export interface Document {
  titre: string;
  texte: string;
}

// Les documents d’une boutique, rangés dans boutiques/<slug>/ : ses CGV
export function chargerDocuments(boutique: string): Document[] {
  const { nom } = chargerBoutique(boutique);
  return [
    {
      titre: `Conditions générales de vente de ${nom}`,
      texte: readFileSync(`boutiques/${boutique}/cgv.md`, "utf8"),
    },
  ];
}

// Chaque document dans sa balise, avec son titre et son contenu séparés,
// comme les autres parties du prompt
export function formaterDocuments(documents: Document[]): string {
  const balises = documents.map(
    (document, i) =>
      `<document index="${i + 1}">\n<source>${document.titre}</source>\n<contenu>\n${document.texte}\n</contenu>\n</document>`,
  );
  return `<documents>\n${balises.join("\n")}\n</documents>`;
}

// Les documents passent en tête du premier message, avant la conversation et la
// question : longs et identiques d’une requête à l’autre, ils viennent d’abord
export function avecDocuments(
  documents: Document[],
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  const [premier, ...suite] = messages;
  if (!premier) return messages;
  const contenu: Anthropic.ContentBlockParam[] =
    typeof premier.content === "string" ? [{ type: "text", text: premier.content }] : premier.content;
  return [
    { role: "user", content: [{ type: "text", text: formaterDocuments(documents) }, ...contenu] },
    ...suite,
  ];
}
