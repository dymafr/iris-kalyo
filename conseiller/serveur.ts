import "../src/base-du-mois.ts";
import { creerConseiller } from "./app.ts";
import { ouvrirRegistre } from "./registre.ts";
import { creerClient } from "../src/client.ts";
import { lireTableau, moisCourant } from "../src/tableau-du-mois.ts";

// Le back-office de Kalyo Shop, écrans Réclamations et Tableau de bord :
//   npm run conseiller
//   npm run conseiller -- --simulation   le tableau de bord sur le mois simulé
// puis http://localhost:3400. Au démarrage, le serveur reprend le suivi de
// chaque session ouverte : celles qui ont tourné pendant l’arrêt se relisent
// dans leur historique.
const PORT = Number(process.env.PORT_CONSEILLER ?? 3400);

// Le tableau de bord : le mois demandé, sinon le mois en cours (ou le mois simulé)
const simulation = process.argv.includes("--simulation");
async function tableau(mois?: string) {
  const lu = await lireTableau(mois ?? (simulation ? "2026-11" : moisCourant()), simulation);
  // Le mois simulé garde sa fausse API pour l’affichage suivant
  if (!simulation) await lu.fermer();
  return { ...lu.tableau, alertes: lu.alertes, simulation };
}

const { app, reprendre } = await creerConseiller({
  anthropic: creerClient(),
  registre: ouvrirRegistre(),
  secret: process.env.MCP_KALYO_SHOP_SECRET,
  tableau,
});
await reprendre();
await app.listen({ port: PORT });
console.log(`Back-office de Kalyo Shop : http://localhost:${PORT}`);
