import { parseArgs } from "node:util";
import { lireTransmissions } from "./conversations.ts";

// La file des demandes transmises aux conseillers d’une boutique :
//   npm run transmissions -- [--boutique atelier-lumen]
const { values } = parseArgs({
  options: { boutique: { type: "string", default: "atelier-lumen" } },
});

const transmissions = lireTransmissions(values.boutique);
if (transmissions.length === 0) console.log("Aucune demande transmise.");
for (const { cree_le, client, intention, urgence, numero_commande, resume } of transmissions) {
  console.log(`[${urgence}] ${intention} · ${numero_commande ?? "sans commande"} · client ${client} · ${cree_le}`);
  console.log(`  ${resume}\n`);
}
