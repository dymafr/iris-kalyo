import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { calculerCout } from "./cout.ts";
import { MODELE_TRI, type Tri, trier } from "./tri.ts";

// Trie chaque message du jeu d’essai et compare au tri attendu, avec le temps
// et le coût de chaque tri :
//   npm run tri-jeu [-- --modele claude-opus-5-5]
const { values } = parseArgs({
  options: { modele: { type: "string", default: MODELE_TRI } },
});
const { modele } = values;

interface Cas {
  id: string;
  boutique: string;
  message: string;
  // Une valeur, ou la liste des valeurs acceptables pour un cas ambigu
  attendu: {
    intention: Tri["intention"] | Tri["intention"][];
    numeroCommande: string | null;
    urgence: Tri["urgence"] | Tri["urgence"][];
    clarification: boolean; // une question au client est-elle attendue ?
  };
}
const { cas } = JSON.parse(readFileSync("conversations/messages-clients.json", "utf8")) as {
  cas: Cas[];
};

const accepte = <T>(attendu: T | T[], obtenu: T) => ([] as T[]).concat(attendu).includes(obtenu);

let conformes = 0;
let cout = 0;
let duree = 0;
for (const { id, boutique, message, attendu } of cas) {
  const resultat = await trier(boutique, message, [], modele);
  const { tri } = resultat;
  cout += calculerCout(modele, resultat.reponse.usage);
  duree += resultat.duree;

  const ecarts: string[] = [];
  if (!accepte(attendu.intention, tri.intention)) ecarts.push("intention");
  if (attendu.numeroCommande !== tri.numeroCommande) ecarts.push("commande");
  if (!accepte(attendu.urgence, tri.urgence)) ecarts.push("urgence");
  if (attendu.clarification !== (tri.clarification !== null)) ecarts.push("clarification");
  if (ecarts.length === 0) conformes++;

  console.log(
    `${ecarts.length ? "✗" : "✓"} ${id.padEnd(22)} ${tri.intention.padEnd(18)} ${(tri.numeroCommande ?? "-").padEnd(10)} ${tri.urgence.padEnd(8)}${String(Math.round(resultat.duree)).padStart(6)} ms${ecarts.length ? `  écart : ${ecarts.join(", ")}` : ""}`,
  );
  if (tri.clarification) console.log(`  question au client : ${tri.clarification}`);
}

console.log(`\nModèle : ${modele}`);
console.log(`${conformes}/${cas.length} tris conformes`);
console.log(`Temps moyen d’un tri : ${Math.round(duree / cas.length)} ms`);
console.log(`Coût : ${cout.toFixed(4)} $, soit ${((cout / cas.length) * 1000).toFixed(2)} $ pour 1 000 messages`);
