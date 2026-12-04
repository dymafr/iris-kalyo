import { readFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";

// Un document de la boutique, qu’Iris consulte pour répondre
export interface Document {
  titre: string;
  texte: string;
}

// Les documents texte d’une boutique, rangés dans boutiques/<slug>/ : ses CGV
export function chargerDocuments(boutique: string): Document[] {
  return [
    {
      titre: "Conditions générales de vente",
      texte: readFileSync(`boutiques/${boutique}/cgv.md`, "utf8"),
    },
  ];
}

// Les citations sont activées sur chaque document : Claude peut alors renvoyer
// au passage exact sur lequel il s’appuie. Une requête ne mélange pas documents
// cités et non cités : tous les blocs document les activent, la facture jointe
// par un client comprise.
const citations = { enabled: true };

// Un document texte dans un bloc document : son titre à part, son texte cité
// au caractère près
export function blocTexte(document: Document): Anthropic.DocumentBlockParam {
  return {
    type: "document",
    source: { type: "text", media_type: "text/plain", data: document.texte },
    title: document.titre,
    citations,
  };
}

// Un PDF passe tel quel, encodé en base64, dans un bloc document : Claude lit
// le texte de chaque page et voit aussi la page en image. Il le cite à la page.
export function blocPdf(donnees: string, titre: string): Anthropic.DocumentBlockParam {
  return {
    type: "document",
    source: { type: "base64", media_type: "application/pdf", data: donnees },
    title: titre,
    citations,
  };
}

// Tous les documents d’une boutique, en blocs : sa politique de retour en PDF,
// puis ses CGV en texte
export function blocsDocuments(boutique: string): Anthropic.DocumentBlockParam[] {
  const politique = readFileSync(`boutiques/${boutique}/politique-de-retour.pdf`).toString("base64");
  const documents = [blocPdf(politique, "Politique de retour"), ...chargerDocuments(boutique).map(blocTexte)];

  // Un point de cache sur le dernier document : tout ce qui le précède, prompt
  // système compris, est gardé en cache une heure. Ce préfixe est le même pour
  // tous les clients de la boutique : chaque conversation le relit.
  const dernier = documents[documents.length - 1];
  if (dernier) dernier.cache_control = { type: "ephemeral", ttl: "1h" };
  return documents;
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
