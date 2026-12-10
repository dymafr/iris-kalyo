import Anthropic from "@anthropic-ai/sdk";
import { creerClient } from "./client.ts";

// Les Skills d’Anthropic, prêtes à l’emploi dans tous les workspaces :
//   npm run skills
// Pour chacune, la date de sa dernière version, puis le début de sa
// description : c’est ce que Claude lit pour décider de la charger
const client = creerClient();
for await (const skill of client.skills.list({ source: "anthropic" })) {
  const version = await client.skills.versions.retrieve(skill.latest_version_id, { skill_id: skill.id });
  const description = version.description.length > 110 ? `${version.description.slice(0, 109)}…` : version.description;
  console.log(`${skill.id.padEnd(5)} · dernière version du ${version.created_at.slice(0, 10)}`);
  console.log(`        ${description}\n`);
}
