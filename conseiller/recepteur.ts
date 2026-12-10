import Anthropic from "@anthropic-ai/sdk";
import Fastify from "fastify";
import { lireIdentifiantsNuit } from "../src/file-de-nuit.ts";
import { ouvrirRegistre } from "./registre.ts";
import { routeWebhooks } from "./webhooks.ts";

// Le récepteur des webhooks d’Anthropic, seul dans son serveur :
//   npm run recepteur
// En production, Caddy lui passe /webhooks/* (deploiement/). Il lit la clé
// d’API et ANTHROPIC_WEBHOOK_SIGNING_KEY dans l’environnement, et l’ID du
// déploiement de nuit dans DEPLOIEMENT_NUIT, sinon dans claude-lock.json.
const PORT = Number(process.env.PORT_RECEPTEUR ?? 3500);
if (!process.env.ANTHROPIC_WEBHOOK_SIGNING_KEY) throw new Error("ANTHROPIC_WEBHOOK_SIGNING_KEY manque : le secret du point d’arrivée, créé dans la Console");
const deploiement = process.env.DEPLOIEMENT_NUIT ?? lireIdentifiantsNuit().deploiement;

const app = Fastify();
await app.register(routeWebhooks, {
  anthropic: new Anthropic(),
  registre: ouvrirRegistre(),
  deploiement,
  alerter: (message) => console.error(`[alerte] ${message}`),
});
await app.listen({ port: PORT, host: process.env.HOTE_RECEPTEUR ?? "127.0.0.1" });
console.log(`Récepteur des webhooks : http://localhost:${PORT}/webhooks/anthropic`);
