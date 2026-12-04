import { readFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import { chargerBoutique } from "./prompt.ts";

// Un document de la boutique, qu’Iris consulte pour répondre
export interface Document {
  titre: string;
  texte: string;
}

// Les documents texte d’une boutique, rangés dans boutiques/<slug>/ : ses CGV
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

// Un PDF passe tel quel, encodé en base64, dans un bloc document : Claude lit
// le texte de chaque page et voit aussi la page en image
export function blocPdf(donnees: string, titre: string): Anthropic.DocumentBlockParam {
  return {
    type: "document",
    source: { type: "base64", media_type: "application/pdf", data: donnees },
    title: titre,
  };
}

// Tous les documents d’une boutique, en blocs : sa politique de retour en PDF,
// puis ses CGV en texte
export function blocsDocuments(boutique: string): Anthropic.ContentBlockParam[] {
  const { nom } = chargerBoutique(boutique);
  const politique = readFileSync(`boutiques/${boutique}/politique-de-retour.pdf`).toString("base64");
  return [
    blocPdf(politique, `Politique de retour de ${nom}`),
    { type: "text", text: formaterDocuments(chargerDocuments(boutique)) },
  ];
}

// Ajoute des blocs au début d’un message du client, avant son texte
export function ajouterEnTete(
  blocs: Anthropic.ContentBlockParam[],
  message: Anthropic.MessageParam,
): Anthropic.MessageParam {
  const contenu: Anthropic.ContentBlockParam[] =
    typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
  return { role: "user", content: [...blocs, ...contenu] };
}

// Les documents passent en tête du premier message, avant la conversation et la
// question : longs et identiques d’une requête à l’autre, ils viennent d’abord
export function avecDocuments(
  documents: Anthropic.ContentBlockParam[],
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  const [premier, ...suite] = messages;
  if (!premier) return messages;
  return [ajouterEnTete(documents, premier), ...suite];
}
