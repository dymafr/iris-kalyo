import Anthropic from "@anthropic-ai/sdk";
import { calculerCout } from "./cout.ts";
import { avecDocuments, chargerDocuments } from "./documents.ts";
import { chargerBoutique, construirePromptSysteme, listerBoutiques } from "./prompt.ts";
import { MODELE } from "./repondre.ts";

// Ce que pèsent les documents de chaque boutique dans une requête, comptés
// avant l’envoi (countTokens est gratuit) :
//   npm run documents
const anthropic = new Anthropic();
const question: Anthropic.MessageParam[] = [{ role: "user", content: "Bonjour, vous livrez en Belgique ?" }];

const compter = async (system: string, messages: Anthropic.MessageParam[]) =>
  (await anthropic.messages.countTokens({ model: MODELE, system, messages })).input_tokens;

console.log(`Modèle : ${MODELE}, une première question avec le prompt d’Iris\n`);
console.log("Boutique            Mots   Jetons des documents   Jetons par mot   Requête entière   Part des documents");
for (const boutique of listerBoutiques()) {
  const systeme = construirePromptSysteme(chargerBoutique(boutique));
  const documents = chargerDocuments(boutique);
  const mots = documents.reduce((total, document) => total + document.texte.split(/\s+/).length, 0);

  // La même requête sans puis avec les documents : la différence, ce sont eux
  const sans = await compter(systeme, question);
  const avec = await compter(systeme, avecDocuments(documents, question));
  const jetons = avec - sans;
  console.log(
    `${boutique.padEnd(18)}${String(mots).padStart(6)}${String(jetons).padStart(23)}${(jetons / mots).toFixed(2).padStart(17)}${String(avec).padStart(18)}${`${Math.round((jetons / avec) * 100)} %`.padStart(21)}`,
  );
  const cout = calculerCout(MODELE, { input_tokens: jetons, output_tokens: 0 });
  console.log(`${"".padEnd(18)}les documents coûtent ${cout.toFixed(4)} $ par message, ${(cout * 1000).toFixed(2)} $ pour 1 000 messages`);
}
