import Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsAgent } from "@anthropic-ai/sdk/resources/beta/agents/agents";
import { comparerVersions, lireIdentifiants } from "./agent-gere.ts";

// Les versions d’Iris Réclamations, ce qui change de l’une à l’autre, puis les
// dernières sessions et la version sur laquelle chacune tourne :
//   npm run versions
const anthropic = new Anthropic();
const { agent } = lireIdentifiants();
const date = (iso: string) => new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short" });
// Une ligne de prompt tient sur une ligne d’écran
const couper = (ligne: string) => (ligne.length > 110 ? `${ligne.slice(0, 109)}…` : ligne);

const versions: BetaManagedAgentsAgent[] = [];
for await (const version of anthropic.beta.agents.versions.list(agent)) versions.push(version);
versions.sort((a, b) => a.version - b.version);

console.log(`${versions[0]?.name ?? agent} : ${versions.length} versions\n`);
for (const [rang, version] of versions.entries()) {
  console.log(`Version ${version.version} · ${date(version.updated_at)}`);
  const precedente = versions[rang - 1];
  for (const ligne of precedente ? comparerVersions(precedente, version) : []) console.log(`  ${couper(ligne)}`);
}

const { data: sessions } = await anthropic.beta.sessions.list({ agent_id: agent, limit: 10 });
console.log("\nDernières sessions :");
for (const session of sessions) {
  console.log(`  ${session.id} · version ${session.agent.version} · ${session.status} · ${session.title ?? ""} · ${date(session.created_at)}`);
}
