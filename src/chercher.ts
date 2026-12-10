import Anthropic from "@anthropic-ai/sdk";
import { blocResultat, chargerCatalogue, chercherProduits } from "./catalogue.ts";
import { MODELE } from "./repondre.ts";
import { creerClient } from "./client.ts";

// La recherche locale dans le catalogue de Bivouac Boréal, et ce que pèsent
// les fiches trouvées une fois passées en résultats de recherche :
//   npm run chercher -- "réchaud brasero cartouche à percer"
const question = process.argv[2];
if (!question) {
  console.error('Usage : npm run chercher -- "message du client"');
  process.exit(1);
}

const boutique = "bivouac-boreal";
const taille = chargerCatalogue(boutique).length;
const debut = performance.now();
const produits = chercherProduits(boutique, question);
const duree = Math.round(performance.now() - debut);
console.log(`${produits.length} fiches sur ${taille}, trouvées en ${duree} ms :`);
for (const produit of produits) {
  console.log(`  ${produit.ref}  ${produit.nom}`);
}

// Les fiches telles que Claude les reçoit : un bloc search_result chacune
const blocs = produits.map(blocResultat);
console.log(`\nLe premier bloc :\n${JSON.stringify(blocs[0], null, 2)}`);

// Le message du client, compté sans les fiches, avec, puis avec les fiches
// mais sans les citations
const anthropic = creerClient();
const compter = async (contenu: Anthropic.ContentBlockParam[]) =>
  (await anthropic.messages.countTokens({ model: MODELE, messages: [{ role: "user", content: contenu }] }))
    .input_tokens;
const message = { type: "text", text: question } as const;
const sans = await compter([message]);
const avec = await compter([...blocs, message]);
const sansCitations = await compter([...blocs.map((bloc) => ({ ...bloc, citations: { enabled: false } })), message]);
console.log(`\nJetons en entrée : ${sans} sans les fiches, ${avec} avec (${avec - sans} pour ${blocs.length} fiches)`);
console.log(`Les mêmes fiches, citations désactivées : ${sansCitations - sans} jetons`);
