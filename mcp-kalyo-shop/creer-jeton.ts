import { parseArgs } from "node:util";
import { creerJeton, DUREE_JETON } from "./jeton.ts";

// Un jeton d’accès au serveur MCP pour une session, à coller dans l’inspecteur
// MCP ou dans une commande curl. Il expire au bout de DUREE_JETON secondes.
//   npm run jeton -- [--boutique atelier-lumen] --client elise
const { values } = parseArgs({
  options: {
    boutique: { type: "string", default: "atelier-lumen" },
    client: { type: "string" },
  },
});
const secret = process.env.MCP_KALYO_SHOP_SECRET;
if (!values.client || !secret) {
  console.error("Usage : npm run jeton -- [--boutique atelier-lumen] --client elise (MCP_KALYO_SHOP_SECRET dans le .env)");
  process.exit(1);
}
console.log(creerJeton({ boutique: values.boutique, client: values.client }, secret));
console.error(`Valable ${DUREE_JETON / 60} minutes, pour ${values.client} dans ${values.boutique}`);
