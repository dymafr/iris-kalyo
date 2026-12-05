import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { fermerCoffre, jetonDuDossier, ouvrirCoffre } from "./coffre.ts";
import { chargerDossier } from "./reclamations.ts";

// Le coffre d’un dossier, ouvert puis archivé : ce que l’API garde, et ce
// qu’elle rend. L’adresse est celle du serveur MCP déployé (MCP_KALYO_SHOP_URL
// dans .env, en https) :
//   npm run coffre -- KS-104950
const { positionals } = parseArgs({ allowPositionals: true });
const serveur = process.env.MCP_KALYO_SHOP_URL;
const secret = process.env.MCP_KALYO_SHOP_SECRET;
if (!serveur?.startsWith("https://") || !secret) {
  console.error("MCP_KALYO_SHOP_URL (l’adresse publique du serveur MCP, en https) et MCP_KALYO_SHOP_SECRET manquent dans .env");
  process.exit(1);
}
const dossier = chargerDossier(positionals[0] ?? "KS-104950");
const anthropic = new Anthropic();

const jeton = jetonDuDossier(dossier, secret);
const { coffre, identifiant } = await ouvrirCoffre(anthropic, dossier, serveur, jeton);
console.log(`Coffre ${coffre.id} · ${coffre.display_name}\n`);
console.log("L’identifiant, tel que l’API le rend :");
console.log(JSON.stringify(identifiant, null, 2));

// Relire le coffre : le jeton n’est dans aucune réponse
const relus = [];
for await (const relu of anthropic.beta.vaults.credentials.list(coffre.id)) relus.push(relu);
const visible = [coffre, identifiant, ...relus].some((reponse) => JSON.stringify(reponse).includes(jeton));
console.log(`\nRelu dans le coffre : ${relus.length} identifiant, jeton ${visible ? "VISIBLE" : "absent de toutes les réponses"}`);

const archive = await fermerCoffre(anthropic, coffre.id);
console.log(`Coffre archivé le ${archive.archived_at} : son secret est effacé`);
