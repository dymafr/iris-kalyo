import Anthropic from "@anthropic-ai/sdk";
import { alertes, lireOrganisation, rapport } from "./organisation.ts";

// L’audit de l’organisation, à relancer chaque mois :
//   npm run audit-organisation              le rapport en tableaux
//   npm run audit-organisation -- --json    le même, en JSON, pour l’enregistrer
// Le code de sortie vaut 1 s’il y a une alerte « à traiter ».
//
// LECTURE SEULE : l’audit ne fait que des GET (src/organisation.ts).
//
// Il a son propre client, avec la clé Admin (ANTHROPIC_ADMIN_KEY), lue par ce
// seul script : une clé Admin gère l’organisation et ne peut pas appeler
// Claude ; une clé de développeur n’a pas à gérer l’organisation. Le SDK
// l’envoie dans l’en-tête Authorization: Bearer.
const cle = process.env.ANTHROPIC_ADMIN_KEY?.trim();
if (!cle) {
  console.error("ANTHROPIC_ADMIN_KEY manque dans .env : une clé Admin (sk-ant-admin…), créée par un admin de l’organisation dans la Console, page Admin keys");
  process.exit(1);
}
const admin = new Anthropic({ apiKey: cle });

const organisation = await lireOrganisation(admin);
const trouvees = alertes(organisation);
if (process.argv.includes("--json")) console.log(JSON.stringify({ le: new Date().toISOString(), ...organisation, alertes: trouvees }, null, 2));
else for (const ligne of rapport(organisation, trouvees)) console.log(ligne);
if (trouvees.some(({ niveau }) => niveau === "à traiter")) process.exitCode = 1;
