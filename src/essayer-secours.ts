import { parseArgs } from "node:util";
import { lireTransmissions } from "./conversations.ts";
import { lireCouts } from "./couts.ts";
import { reponseDeSecours } from "./secours.ts";

// La réponse de secours, une fois, contre la vraie API (une requête à Claude
// Haiku 5.5, moins d’un centime) :
//   npm run secours -- [--boutique atelier-lumen] [--client noe] [--plafond] "Mon message"
// --plafond : le cas du plafond de dépenses, le texte fixe, sans appel à l’API.

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    boutique: { type: "string", default: "atelier-lumen" },
    client: { type: "string", default: "noe" },
    plafond: { type: "boolean", default: false },
  },
});
const boutique = values.boutique;
const client = values.client;
const question = positionals.join(" ") || "Bonjour, ma commande KS-104823 n’est toujours pas arrivée, vous pouvez regarder ?";

// Le journal des coûts date ses lignes en UTC, au format de SQLite (AAAA-MM-JJ HH:MM:SS)
const debut = new Date().toISOString().replace("T", " ").slice(0, 19);
const avant = performance.now();
const texte = await reponseDeSecours({ boutique, client, question }, values.plafond ? "plafond-depenses" : "rampe");
const duree = ((performance.now() - avant) / 1000).toFixed(1);

console.log(`Client : ${question}\n`);
console.log(`Iris (secours, ${duree} s) : ${texte}\n`);
const transmission = lireTransmissions(boutique).at(-1);
console.log(`Transmis au conseiller : ${transmission?.client}, « ${transmission?.resume} »`);
const cout = lireCouts(debut).reduce((total, ligne) => total + ligne.cout, 0);
console.log(`Coût : ${cout.toFixed(4)} $`);
