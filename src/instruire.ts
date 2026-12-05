import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { type AppelEnAttente, instruire, lireIdentifiants, resumerAppel, resumerUsage } from "./agent-gere.ts";
import { chargerDossier } from "./reclamations.ts";

// Instruit un dossier de réclamation avec Iris Réclamations, l’agent géré créé
// par ant apply (ses ID sont dans claude-lock.json) :
//   npm run instruire -- KS-104950
// --version épingle la session sur une version de l’agent :
//   npm run instruire -- KS-104950 --version 1
// Quand l’agent déclare le serveur MCP du back-office, MCP_KALYO_SHOP_SECRET
// (dans .env) signe le jeton que la session reçoit par son coffre.
// Un appel qui attend un accord est posé au conseiller dans le terminal ; la
// réponse peut aussi arriver par l’entrée standard :
//   printf 'o\n' | npm run instruire -- KS-104950
const { positionals, values } = parseArgs({ allowPositionals: true, options: { version: { type: "string" } } });
const dossier = chargerDossier(positionals[0] ?? "KS-104950");
const anthropic = new Anthropic();

// Les réponses du conseiller, ligne à ligne : l’itérateur garde les lignes
// arrivées avant la question
const entree = createInterface({ input: process.stdin });
const lignes = entree[Symbol.asyncIterator]();
async function accorder({ nom, entree: argument }: AppelEnAttente): Promise<boolean> {
  process.stdout.write(`Accorder ${resumerAppel(nom, argument)} ? [o/N] `);
  const { value, done } = await lignes.next();
  const reponse = done ? "" : String(value).trim();
  // Une réponse arrivée par l’entrée standard ne s’affiche pas d’elle-même
  if (!process.stdin.isTTY) process.stdout.write(`${reponse}\n`);
  return /^o(ui)?$/i.test(reponse);
}

const version = values.version ? Number(values.version) : undefined;
const secret = process.env.MCP_KALYO_SHOP_SECRET;
try {
  const { usage } = await instruire(anthropic, lireIdentifiants(), dossier, { version, secret, accorder });
  console.log(resumerUsage(usage));
} finally {
  entree.close();
}
