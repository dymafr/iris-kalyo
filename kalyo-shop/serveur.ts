import { setTimeout } from "node:timers/promises";
import Fastify, { type FastifyReply } from "fastify";
import { BOUTIQUES, type Commande, commandesDuClient, lireBoutique, statutDe, trouverCommande } from "./base.ts";
import { AUJOURDHUI } from "./dates.ts";
import { verifierRetour } from "./retours.ts";
import { suivreColis } from "./suivi.ts";

// Le back-office de Kalyo Shop : les commandes des clients de chaque boutique,
// en lecture seule. Une petite API HTTP, lancée à part, que les outils d’Iris
// appellent.
//   npm run kalyo-shop, puis http://localhost:3100/boutiques/atelier-lumen/clients/lea/commandes
const { hostname, port } = new URL(process.env.KALYO_SHOP_URL ?? "http://localhost:3100");
const app = Fastify();

// Une latence simulée, en millisecondes, comme celle d’un vrai back-office :
// KALYO_SHOP_LATENCE=800 npm run kalyo-shop
const latence = Number(process.env.KALYO_SHOP_LATENCE ?? 0);
if (latence > 0) app.addHook("onRequest", () => setTimeout(latence));

// Une ligne par requête : on voit passer les appels des outils d’Iris
app.addHook("onResponse", async (requete, reponse) => {
  console.log(`${requete.method} ${requete.url} → ${reponse.statusCode}`);
});

// Toutes les routes partent d’un client dans une boutique : aucune ne lit les
// commandes d’un autre client. Fastify vérifie ces paramètres avant la route.
interface Route {
  Params: { boutique: string; client: string; numero: string };
}
const parametres = {
  type: "object",
  properties: {
    boutique: { type: "string", enum: BOUTIQUES },
    client: { type: "string", pattern: "^[A-Za-z0-9-]{1,64}$" },
    numero: { type: "string", pattern: "^KS-[0-9]{6}$" },
  },
};
const schema = { params: parametres };

// La même réponse pour une commande qui n’existe pas et pour celle d’un autre
// client : on n’apprend rien des commandes des autres
function introuvable(reponse: FastifyReply, numero: string) {
  return reponse.code(404).send({
    erreur: "commande_introuvable",
    message: `Aucune commande ${numero} pour ce client dans cette boutique.`,
  });
}

// Les commandes du client, des plus récentes aux plus anciennes
app.get<Route>("/boutiques/:boutique/clients/:client/commandes", { schema }, async (requete) => {
  const { boutique, client } = requete.params;
  const commandes = commandesDuClient(boutique, client).toReversed();
  return {
    dateDuJour: AUJOURDHUI,
    commandes: commandes.map((commande) => ({
      numero: commande.numero,
      passeeLe: commande.passeeLe,
      statut: statutDe(commande),
      articles: commande.articles.map((article) => article.nom),
      total: commande.total,
    })),
  };
});

// Le détail d’une commande : articles, prix, livraison
app.get<Route>("/boutiques/:boutique/clients/:client/commandes/:numero", { schema }, async (requete, reponse) => {
  const { boutique, client, numero } = requete.params;
  const commande = trouverCommande(boutique, client, numero);
  if (!commande) return introuvable(reponse, numero);
  return detail(commande);
});

// Le suivi du colis
app.get<Route>("/boutiques/:boutique/clients/:client/commandes/:numero/suivi", { schema }, async (requete, reponse) => {
  const { boutique, client, numero } = requete.params;
  const commande = trouverCommande(boutique, client, numero);
  if (!commande) return introuvable(reponse, numero);
  return suivreColis(commande);
});

// Ce qui peut encore être retourné, selon la politique de la boutique
app.get<Route>("/boutiques/:boutique/clients/:client/commandes/:numero/retour", { schema }, async (requete, reponse) => {
  const { boutique, client, numero } = requete.params;
  const commande = trouverCommande(boutique, client, numero);
  if (!commande) return introuvable(reponse, numero);
  return verifierRetour(commande, lireBoutique(boutique).retours);
});

function detail(commande: Commande) {
  const { numero, passeeLe, destinataire, articles, livraison, total, retour } = commande;
  return { numero, passeeLe, statut: statutDe(commande), destinataire, articles, livraison, total, retour };
}

await app.listen({ host: hostname, port: Number(port) });
console.log(`Back-office de Kalyo Shop sur http://${hostname}:${port}, date du jour : ${AUJOURDHUI}, latence : ${latence} ms`);
