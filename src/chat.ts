import { parseArgs } from "node:util";
import { lireConversation } from "./conversations.ts";
import { calculerCout } from "./cout.ts";
import { LIMITE_JETONS, MODELE_RESUME } from "./historique.ts";
import { lirePiece } from "./pieces.ts";
import { MODELE, repondreEnDirect } from "./repondre.ts";
import { comprendre, decrireSuite } from "./router.ts";
import type { Source } from "./sources.ts";
import { MODELE_TRI } from "./tri.ts";

// Un message envoyé dans le chat d’une boutique, comme depuis son site :
//   npm run chat -- [--boutique atelier-lumen] --client lea [--piece facture.pdf] "Bonjour…"
// Sans message, affiche la conversation enregistrée de ce client.
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    boutique: { type: "string", default: "atelier-lumen" },
    client: { type: "string" },
    piece: { type: "string" },
  },
});
const { boutique, client: idClient } = values;
const question = positionals[0];
if (!idClient) {
  console.error('Usage : npm run chat -- [--boutique atelier-lumen] --client lea [--piece facture.pdf] ["message du client"]');
  process.exit(1);
}

// L’historique de ce client dans cette boutique, lu dans la base
const historique = lireConversation(boutique, idClient);
if (!question) {
  if (historique.length === 0) console.log("Aucune conversation enregistrée.");
  for (const message of historique) {
    console.log(`${message.role === "user" ? "Client" : "Iris"} : ${message.content}`);
  }
  process.exit(0);
}
console.log(`Historique : ${historique.length} message(s) enregistré(s)\n`);

// La pièce jointe, comme si le client l’avait déposée dans le chat
const piece = values.piece ? lirePiece(values.piece) : undefined;
if (piece) console.log(`Pièce jointe : ${piece.nom}\n`);

const demande = { boutique, client: idClient, question, piece };
const debut = performance.now();

// Avant de répondre, Iris comprend la demande et décide de la suite
const compris = await comprendre(demande);
const { tri, suite } = compris;
console.log(
  `Tri : ${tri.intention}, urgence ${tri.urgence}, commande ${tri.numeroCommande ?? "aucune"}`,
);
console.log(`Suite : ${decrireSuite(suite)}\n`);

// La réponse s’affiche au fil de l’eau, morceau par morceau, et chaque passage
// cité est suivi du numéro de ses sources
let premierMot = 0;
const sources = new Map<number, Source>();
process.stdout.write("Iris : ");
const { message, preparation, produits } = await repondreEnDirect(demande, suite, {
  surTexte: (texte) => {
    premierMot ||= performance.now() - debut;
    process.stdout.write(texte);
  },
  surSources: (cites) => {
    process.stdout.write(` [${cites.map((source) => source.numero).join(", ")}]`);
    for (const source of cites) sources.set(source.numero, source);
  },
});
const fin = performance.now() - debut;

if (produits.length > 0) {
  console.log(`\n\nFiches du catalogue jointes : ${produits.map((produit) => produit.ref).join(", ")}`);
}
if (sources.size > 0) console.log("\n\nSources :");
for (const { numero, document, page, extrait } of sources.values()) {
  console.log(`  [${numero}] ${document}${page ? `, page ${page}` : ""} : « ${extrait.replace(/\s+/g, " ")} »`);
}

console.log(`\n\nstop_reason : ${message.stop_reason}`);
console.log(
  `Prompt et conversation, comptés avant l’envoi : ${preparation.jetons} jetons (limite : ${LIMITE_JETONS})`,
);
// Avec le cache, input_tokens ne compte plus que les jetons lus hors du cache
const { input_tokens, cache_creation_input_tokens, cache_read_input_tokens } = message.usage;
console.log(
  `Jetons en entrée : ${input_tokens} hors cache, ${cache_creation_input_tokens ?? 0} écrits dans le cache, ${cache_read_input_tokens ?? 0} lus dans le cache`,
);
if (preparation.nouveauResume) {
  console.log(
    `Conversation résumée par ${MODELE_RESUME} : ${preparation.nouveauResume.messages} messages remplacés (${preparation.coutResume.toFixed(6)} $)`,
  );
}

// Le temps et le coût de chaque modèle : le tri, puis la réponse
const coutTri = calculerCout(MODELE_TRI, compris.reponse.usage);
const coutReponse = calculerCout(MODELE, message.usage);
console.log(`\nTri (${MODELE_TRI}) : ${Math.round(compris.duree)} ms, ${coutTri.toFixed(6)} $`);
console.log(
  `Réponse (${MODELE}) : premier mot après ${Math.round(premierMot)} ms, fin après ${Math.round(fin)} ms (tri compris), ${coutReponse.toFixed(6)} $`,
);
