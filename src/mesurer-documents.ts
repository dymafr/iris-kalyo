import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { calculerCout } from "./cout.ts";
import { avecDocuments, blocsDocuments, chargerDocuments } from "./documents.ts";
import { chargerBoutique, construirePromptSysteme, listerBoutiques } from "./prompt.ts";
import { MODELE } from "./repondre.ts";
import { creerClient } from "./client.ts";

// Ce que pèsent les documents de chaque boutique dans une requête, comptés
// avant l’envoi (countTokens est gratuit) :
//   npm run documents
const anthropic = creerClient();
const question: Anthropic.MessageParam[] = [{ role: "user", content: "Bonjour, vous livrez en Belgique ?" }];

const compter = async (system: string, messages: Anthropic.MessageParam[]) =>
  (await anthropic.messages.countTokens({ model: MODELE, system, messages })).input_tokens;

// Le nombre de pages d’un PDF : chaque page y est un objet /Type /Page
const compterPages = (pdf: Buffer) => pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length ?? 0;

console.log(`Modèle : ${MODELE}, une première question avec le prompt d’Iris`);
for (const boutique of listerBoutiques()) {
  const systeme = construirePromptSysteme(chargerBoutique(boutique));
  // countTokens n’accepte pas les fichiers téléversés : les documents partent en entier
  const [politique, cgv] = blocsDocuments(boutique, { televerses: false });
  if (!politique || !cgv) throw new Error(`${boutique} : documents manquants`);
  const mots = chargerDocuments(boutique).reduce((total, document) => total + document.texte.split(/\s+/).length, 0);
  const pdf = readFileSync(`boutiques/${boutique}/politique-de-retour.pdf`);
  const pages = compterPages(pdf);

  // La même requête sans documents, avec les CGV, puis avec tout : les
  // différences, ce sont eux
  const sans = await compter(systeme, question);
  const avecCgv = await compter(systeme, avecDocuments([cgv], question));
  const avecTout = await compter(systeme, avecDocuments([politique, cgv], question));
  const jetonsCgv = avecCgv - sans;
  const jetonsPdf = avecTout - avecCgv;
  const cout = calculerCout(MODELE, { input_tokens: avecTout - sans, output_tokens: 0 });

  console.log(`\n${boutique}`);
  console.log(`  CGV, en texte                 ${`${mots} mots`.padEnd(18)}${String(jetonsCgv).padStart(7)} jetons   ${(jetonsCgv / mots).toFixed(2)} par mot`);
  console.log(`  Politique de retour, en PDF   ${`${pages} pages, ${Math.round(pdf.length / 1024)} Ko`.padEnd(18)}${String(jetonsPdf).padStart(7)} jetons   ${Math.round(jetonsPdf / pages)} par page`);
  console.log(`  Requête entière               ${"".padEnd(18)}${String(avecTout).padStart(7)} jetons   documents : ${Math.round(((avecTout - sans) / avecTout) * 100)} %, ${cout.toFixed(4)} $ par message`);
}
