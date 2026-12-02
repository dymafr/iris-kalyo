import { parseArgs } from "node:util";
import { lireConversation } from "./conversations.ts";
import { calculerCout } from "./cout.ts";
import { LIMITE_JETONS, MODELE_RESUME } from "./historique.ts";
import { MODELE, repondreEnDirect } from "./repondre.ts";
import { comprendre, decrireSuite } from "./router.ts";

// Un message envoyé dans le chat d’une boutique, comme depuis son site :
//   npm run chat -- [--boutique atelier-lumen] --client lea "Bonjour…"
// Sans message, affiche la conversation enregistrée de ce client.
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    boutique: { type: "string", default: "atelier-lumen" },
    client: { type: "string" },
  },
});
const { boutique, client: idClient } = values;
const question = positionals[0];
if (!idClient) {
  console.error('Usage : npm run chat -- [--boutique atelier-lumen] --client lea ["message du client"]');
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

const demande = { boutique, client: idClient, question };
const debut = performance.now();

// Avant de répondre, Iris comprend la demande et décide de la suite
const { tri, suite } = await comprendre(demande);
console.log(
  `Tri : ${tri.intention}, urgence ${tri.urgence}, commande ${tri.numeroCommande ?? "aucune"}`,
);
console.log(`Suite : ${decrireSuite(suite)}\n`);

// La réponse s’affiche au fil de l’eau, morceau par morceau
let premierMot = 0;
process.stdout.write("Iris : ");
const { message, preparation } = await repondreEnDirect(demande, suite, (texte) => {
  premierMot ||= performance.now() - debut;
  process.stdout.write(texte);
});
const fin = performance.now() - debut;

console.log(`\n\nPremier mot après ${Math.round(premierMot)} ms, réponse complète après ${Math.round(fin)} ms`);
console.log(`stop_reason : ${message.stop_reason}`);
console.log(`Jetons en entrée, comptés avant l’envoi : ${preparation.jetons} (limite : ${LIMITE_JETONS})`);
if (preparation.nouveauResume) {
  console.log(
    `Conversation résumée par ${MODELE_RESUME} : ${preparation.nouveauResume.messages} messages remplacés (${preparation.coutResume.toFixed(6)} $)`,
  );
}
console.log(`Coût : ${calculerCout(MODELE, message.usage).toFixed(6)} $`);
