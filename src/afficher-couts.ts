import { parseArgs } from "node:util";
import { creerClient } from "./client.ts";
import { coutReclamationsParBoutique, sessionsDeReclamation } from "./couts-reclamations.ts";
import { lireCouts, parBoutique, parConversation, type Poste } from "./couts.ts";

// Ce que coûtent les conversations du chat et les réclamations, par boutique :
//   npm run couts [-- --depuis 2026-12-11] [--reclamations]
// Le chat : le journal des coûts de la base d’Iris (src/couts.ts), gratuit.
// Les réclamations (--reclamations) : les sessions de l’agent géré, relues chez
// Anthropic (une lecture, gratuite elle aussi).

const { values } = parseArgs({
  options: {
    depuis: { type: "string" },
    reclamations: { type: "boolean", default: false },
  },
});
const { depuis } = values;
if (depuis && !/^\d{4}-\d{2}-\d{2}$/.test(depuis)) {
  console.error("--depuis attend une date AAAA-MM-JJ");
  process.exit(1);
}

const dollars = (montant: number, chiffres = 4) => `${montant.toFixed(chiffres)} $`;
const NOMS: Record<Poste, string> = { tri: "tri", reponse: "réponse", compaction: "compaction" };
const detail = (parPoste: Partial<Record<Poste, number>>) =>
  (Object.entries(parPoste) as [Poste, number][]).map(([poste, montant]) => `${NOMS[poste]} ${dollars(montant)}`).join(", ");

const lignes = lireCouts(depuis);
const conversations = parConversation(lignes);
const total = conversations.reduce((somme, conversation) => somme + conversation.cout, 0);
const messages = conversations.reduce((somme, conversation) => somme + conversation.messages, 0);
console.log(
  `Chat${depuis ? ` depuis le ${depuis}` : ""} : ${conversations.length} conversation(s), ${messages} message(s) de clients, ${dollars(total)}`,
);
if (messages > 0) console.log(`  Par message de client : ${dollars(total / messages)} en moyenne`);
for (const boutique of parBoutique(conversations)) {
  console.log(`\n${boutique.boutique} : ${boutique.conversations} conversation(s), ${boutique.messages} message(s), ${dollars(boutique.cout)}`);
  console.log(`  Par conversation : moyenne ${dollars(boutique.moyenne)}, médiane ${dollars(boutique.mediane)}`);
  console.log(`  Par poste : ${detail(boutique.parPoste)}`);
  const { client, messages: nombre, cout } = boutique.plusChere;
  console.log(`  La plus chère : ${client}, ${nombre} message(s), ${dollars(cout)}`);
}

if (values.reclamations) {
  const sessions = await sessionsDeReclamation(creerClient(), depuis);
  const boutiques = coutReclamationsParBoutique(sessions);
  const totalReclamations = boutiques.reduce((somme, boutique) => somme + boutique.cout, 0);
  const instruites = boutiques.reduce((somme, boutique) => somme + boutique.sessions, 0);
  console.log(`\nRéclamations instruites par l’agent géré${depuis ? ` depuis le ${depuis}` : ""} : ${instruites} session(s), ${dollars(totalReclamations, 2)}`);
  for (const boutique of boutiques) {
    console.log(
      `  ${boutique.boutique} : ${boutique.sessions} session(s), ${dollars(boutique.cout, 2)} ; moyenne ${dollars(boutique.moyenne, 2)}, médiane ${dollars(boutique.mediane, 2)}`,
    );
    console.log(`    La plus chère : ${boutique.plusChere.commande} (${boutique.plusChere.session}), ${dollars(boutique.plusChere.cout, 2)}`);
  }
}
