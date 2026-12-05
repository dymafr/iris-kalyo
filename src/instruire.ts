import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { instruire, lireIdentifiants, resumerUsage } from "./agent-gere.ts";
import { chargerDossier } from "./reclamations.ts";

// Instruit un dossier de réclamation avec Iris Réclamations, l’agent géré créé
// par ant apply (ses ID sont dans claude-lock.json) :
//   npm run instruire -- KS-104950
// --version épingle la session sur une version de l’agent :
//   npm run instruire -- KS-104950 --version 1
// Quand l’agent déclare le serveur MCP du back-office, MCP_KALYO_SHOP_SECRET
// (dans .env) signe le jeton que la session reçoit par son coffre.
const { positionals, values } = parseArgs({ allowPositionals: true, options: { version: { type: "string" } } });
const dossier = chargerDossier(positionals[0] ?? "KS-104950");
const anthropic = new Anthropic();

const version = values.version ? Number(values.version) : undefined;
const secret = process.env.MCP_KALYO_SHOP_SECRET;
const { usage } = await instruire(anthropic, lireIdentifiants(), dossier, { version, secret });
console.log(resumerUsage(usage));
