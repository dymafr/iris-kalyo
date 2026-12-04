import type Anthropic from "@anthropic-ai/sdk";
import { avecDocuments, blocsDocuments } from "./documents.ts";
import { supprimerDocuments, televerserDocuments } from "./fichiers.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { MODELE } from "./repondre.ts";

// Les documents des boutiques dans l’API Files : téléversés une fois, puis
// désignés par leur identifiant à chaque requête.
//   npm run televerser                    téléverse et écrit fichiers.local.json
//   npm run televerser -- --supprimer     les supprime du workspace
if (process.argv.includes("--supprimer")) {
  const ids = await supprimerDocuments();
  console.log(`${ids.length} fichier(s) supprimé(s) du workspace : ${ids.join(", ")}`);
  process.exit(0);
}

console.log("Boutique            Fichier                    Identifiant                         Type              Taille");
for (const { boutique, fichier } of await televerserDocuments()) {
  console.log(
    `${boutique.padEnd(20)}${fichier.filename.padEnd(27)}${fichier.id.padEnd(36)}${fichier.mime_type.padEnd(18)}${Math.round(fichier.size_bytes / 1024)} Ko`,
  );
}

// Ce que pèse une requête d’Atelier Lumen, documents en entier puis désignés
// par leur identifiant : le corps JSON envoyé à l’API
const boutique = "atelier-lumen";
const requete = (documents: Anthropic.DocumentBlockParam[]) => ({
  model: MODELE,
  system: construirePromptSysteme(chargerBoutique(boutique)),
  messages: avecDocuments(documents, [{ role: "user", content: "Bonjour, vous livrez en Belgique ?" }]),
});
const ko = (documents: Anthropic.DocumentBlockParam[]) =>
  Math.round(Buffer.byteLength(JSON.stringify(requete(documents))) / 1024);
console.log(
  `\nUne requête d’Atelier Lumen : ${ko(blocsDocuments(boutique, { televerses: false }))} Ko avec les documents en entier, ${ko(blocsDocuments(boutique))} Ko avec leurs identifiants`,
);
