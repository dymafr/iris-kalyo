import { demarrerFausseApi, type ReponseFausse } from "./fausse-api.ts";

// La fausse API, lancée à part sur le port 3200, pour y pointer le serveur du
// chat, avec une clé factice : la variable d’environnement l’emporte sur .env.
//   npm run fausse-api -- surcharge
//   ANTHROPIC_BASE_URL=http://127.0.0.1:3200 ANTHROPIC_API_KEY=cle-factice npm run serveur
const SCENARIOS: Record<string, ReponseFausse[]> = {
  // L’API surchargée, à chaque requête
  surcharge: [{ erreur: { statut: 529, type: "overloaded_error", message: "Overloaded" } }],
};

const nom = process.argv[2] ?? "surcharge";
const scenario = SCENARIOS[nom];
if (!scenario) {
  console.error(`Scénario inconnu : ${nom}. Scénarios : ${Object.keys(SCENARIOS).join(", ")}`);
  process.exit(1);
}
const { url } = await demarrerFausseApi(scenario, { port: 3200 });
console.log(`Fausse API sur ${url}, scénario « ${nom} »`);
