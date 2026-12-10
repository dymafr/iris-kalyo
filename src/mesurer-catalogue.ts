import Anthropic from "@anthropic-ai/sdk";
import { calculerCout } from "./cout.ts";
import { chargerCatalogue, lignesProduit } from "./catalogue.ts";
import { MODELE } from "./repondre.ts";
import { creerClient } from "./client.ts";

// Le catalogue de Bivouac Boréal tient-il dans le contexte ? Ses fiches
// comptées par tranches de 1 000, avant l’envoi (countTokens est gratuit) :
//   npm run catalogue
const FENETRE = 1_000_000; // la fenêtre de contexte des modèles actuels
const TRANCHE = 1000;

const anthropic = creerClient();
const compter = async (texte: string) =>
  (await anthropic.messages.countTokens({ model: MODELE, messages: [{ role: "user", content: texte }] }))
    .input_tokens;

const catalogue = chargerCatalogue("bivouac-boreal");
const fiches = catalogue.map((produit) => lignesProduit(produit).join("\n"));
const texte = fiches.join("\n\n");
console.log(`Catalogue de Bivouac Boréal : ${catalogue.length} produits`);
console.log(`En texte : ${texte.length.toLocaleString("fr-FR")} caractères, ${(Buffer.byteLength(texte) / 1e6).toFixed(1)} Mo`);
console.log(`Une fiche :\n  ${fiches[0]?.replaceAll("\n", "\n  ")}\n`);

// Chaque tranche est comptée seule, moins ce que coûte un message vide
const vide = await compter(".");
let jetons = 0;
for (let debut = 0; debut < fiches.length; debut += TRANCHE) {
  jetons += (await compter(fiches.slice(debut, debut + TRANCHE).join("\n\n"))) - vide;
}
console.log(`Jetons, par tranches de ${TRANCHE} : ${jetons.toLocaleString("fr-FR")}, soit ${Math.round(jetons / catalogue.length)} par fiche`);
console.log(`Fenêtre de contexte de ${MODELE} : ${FENETRE.toLocaleString("fr-FR")} jetons, ${Math.round((jetons / FENETRE) * 100)} % pris par le catalogue seul`);

// Et le catalogue entier dans une seule requête ?
try {
  console.log(`Compté d’un bloc : ${(await compter(texte)).toLocaleString("fr-FR")} jetons`);
} catch (erreur) {
  if (!(erreur instanceof Anthropic.APIError)) throw erreur;
  console.log(`Compté d’un bloc : erreur ${erreur.status}, ${erreur.message}`);
}

// Ce que coûterait chaque message, s’il tenait : tout en entrée, ou relu dans le cache
const entree = calculerCout(MODELE, { input_tokens: jetons, output_tokens: 0 });
const relu = calculerCout(MODELE, { input_tokens: 0, cache_read_input_tokens: jetons, output_tokens: 0 });
console.log(`\nPar message sur ${MODELE} : ${entree.toFixed(2)} $ en entrée, ${relu.toFixed(2)} $ relu dans le cache`);
