import Anthropic from "@anthropic-ai/sdk";
import { MODELE } from "./repondre.ts";
import { decider, decrireSuite } from "./router.ts";
import { trier } from "./tri.ts";
import { creerClient } from "./client.ts";

// Un outil décrit à Claude : il peut le demander, mais il ne l’exécute pas.
//   npm run outil -- "Bonjour, ma commande KS-104823 n’est toujours pas arrivée. Elle en est où ?"
const question = process.argv[2];
if (!question) {
  console.error('Usage : npm run outil -- "message du client"');
  process.exit(1);
}

// Le tri envoie cette demande vers un outil…
const { tri } = await trier("atelier-lumen", question);
console.log(`Suite : ${decrireSuite(decider(tri))}\n`);

// … que voici : un nom, une description, et le schéma JSON de ce qu’il attend
const suivreCommande: Anthropic.Tool = {
  name: "suivre_commande",
  description: "Donne l’état de livraison d’une commande : où en est le colis, et quand il doit arriver.",
  input_schema: {
    type: "object",
    properties: {
      numero_commande: { type: "string", description: "Le numéro de la commande, par exemple KS-104823" },
    },
    required: ["numero_commande"],
  },
};

const anthropic = creerClient();
const message = await anthropic.messages.create({
  model: MODELE,
  max_tokens: 16000,
  tools: [suivreCommande],
  messages: [{ role: "user", content: question }],
});

// La réponse telle quelle, à une chose près : la signature de la réflexion,
// très longue, est abrégée
const abreger = (cle: string, valeur: unknown) =>
  cle === "signature" && typeof valeur === "string" ? `${valeur.slice(0, 20)}… (${valeur.length} caractères)` : valeur;
console.log(JSON.stringify(message, abreger, 2));
