import { creerConseiller } from "./app.ts";
import { ouvrirRegistre } from "./registre.ts";
import { creerClient } from "../src/client.ts";

// Le back-office de Kalyo Shop, écran Réclamations :
//   npm run conseiller
// puis http://localhost:3400. Au démarrage, le serveur reprend le suivi de
// chaque session ouverte : celles qui ont tourné pendant l’arrêt se relisent
// dans leur historique.
const PORT = Number(process.env.PORT_CONSEILLER ?? 3400);

const { app, reprendre } = await creerConseiller({
  anthropic: creerClient(),
  registre: ouvrirRegistre(),
  secret: process.env.MCP_KALYO_SHOP_SECRET,
});
await reprendre();
await app.listen({ port: PORT });
console.log(`Back-office de Kalyo Shop : http://localhost:${PORT}`);
