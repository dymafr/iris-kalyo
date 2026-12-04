import { creerBackOffice } from "./app.ts";
import { AUJOURDHUI } from "./dates.ts";

// Le back-office de Kalyo Shop, lancé à part : les outils d’Iris l’appellent.
//   npm run kalyo-shop, puis http://localhost:3100/boutiques/atelier-lumen/clients/lea/commandes
const { hostname, port } = new URL(process.env.KALYO_SHOP_URL ?? "http://localhost:3100");

// Une latence simulée, en millisecondes, comme celle d’un vrai back-office :
// KALYO_SHOP_LATENCE=800 npm run kalyo-shop
const latence = Number(process.env.KALYO_SHOP_LATENCE ?? 0);

// Une ligne par requête : on voit passer les appels des outils d’Iris
const app = creerBackOffice({ latence });
await app.listen({ host: hostname, port: Number(port) });
console.log(`Back-office de Kalyo Shop sur http://${hostname}:${port}, date du jour : ${AUJOURDHUI}, latence : ${latence} ms`);
