import Anthropic from "@anthropic-ai/sdk";
import { avecDocuments, blocsDocuments } from "./documents.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { MODELE } from "./repondre.ts";
import { creerClient } from "./client.ts";

// Les citations dans le flux d’une réponse : quand elles arrivent, et sous
// quelle forme. Les documents d’Atelier Lumen, citations activées :
//   npm run citations -- "Je peux renvoyer une ampoule que j’ai essayée ?"
const question = process.argv[2];
if (!question) {
  console.error('Usage : npm run citations -- "message du client"');
  process.exit(1);
}

const boutique = "atelier-lumen";
const anthropic = creerClient();
const stream = anthropic.messages.stream({
  model: MODELE,
  max_tokens: 16000,
  system: construirePromptSysteme(chargerBoutique(boutique)),
  messages: avecDocuments(blocsDocuments(boutique), [{ role: "user", content: question }]),
  output_config: { effort: "low" },
});

// Où se trouve le passage cité : des caractères dans un texte, des pages dans un PDF
function lieu(citation: Anthropic.TextCitation): string {
  if (citation.type === "char_location") return `caractères ${citation.start_char_index} à ${citation.end_char_index}`;
  if (citation.type === "page_location") return `pages ${citation.start_page_number} à ${citation.end_page_number} (exclue)`;
  return citation.type;
}
const court = (texte: string) => JSON.stringify(texte.length > 60 ? `${texte.slice(0, 60)}…` : texte);

for await (const evenement of stream) {
  if (evenement.type === "content_block_start") {
    console.log(`\ncontent_block_start  bloc ${evenement.index} : ${evenement.content_block.type}`);
  } else if (evenement.type === "content_block_delta" && evenement.delta.type === "text_delta") {
    console.log(`  text_delta         ${court(evenement.delta.text)}`);
  } else if (evenement.type === "content_block_delta" && evenement.delta.type === "citations_delta") {
    // Une citation entière par événement, avant ou pendant le texte qu’elle appuie
    const { citation } = evenement.delta;
    const titre = "document_title" in citation ? citation.document_title : "";
    console.log(`  citations_delta    ${citation.type}, « ${titre} », ${lieu(citation)}`);
    console.log(`                     cited_text : ${court(citation.cited_text)}`);
  } else if (evenement.type === "content_block_stop") {
    console.log(`content_block_stop   bloc ${evenement.index}`);
  }
}

// Le message complet : le texte découpé en blocs, avec ou sans citations
const message = await stream.finalMessage();
console.log("\nLe message final :");
for (const bloc of message.content) {
  if (bloc.type !== "text") continue;
  console.log(`  ${(bloc.citations ? `${bloc.citations.length} citation(s)` : "sans citation").padEnd(14)} ${court(bloc.text)}`);
}
console.log(`\nJetons en entrée : ${message.usage.input_tokens}, en sortie : ${message.usage.output_tokens}`);

// Ce que les citations ajoutent en entrée : la même requête, comptée sans elles
// (countTokens n’accepte pas les fichiers téléversés : les documents partent en entier)
const documentsSansCitations = blocsDocuments(boutique, { televerses: false }).map((bloc) => ({
  ...bloc,
  citations: { enabled: false },
}));
const { input_tokens: sansCitations } = await anthropic.messages.countTokens({
  model: MODELE,
  system: construirePromptSysteme(chargerBoutique(boutique)),
  messages: avecDocuments(documentsSansCitations, [{ role: "user", content: question }]),
});
console.log(`Sans les citations, la même requête : ${sansCitations} jetons en entrée`);
