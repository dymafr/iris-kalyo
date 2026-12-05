import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { instruire, lireIdentifiants, resumerUsage } from "./agent-gere.ts";
import { chargerDossier } from "./reclamations.ts";

// Instruit un dossier de réclamation avec Iris Réclamations, l’agent géré créé
// par ant apply (ses ID sont dans claude-lock.json) :
//   npm run instruire -- KS-104950
const { positionals } = parseArgs({ allowPositionals: true });
const dossier = chargerDossier(positionals[0] ?? "KS-104950");
const anthropic = new Anthropic();

const { usage } = await instruire(anthropic, lireIdentifiants(), dossier);
console.log(resumerUsage(usage));
