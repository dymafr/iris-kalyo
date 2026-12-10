import Anthropic, { type ClientOptions } from "@anthropic-ai/sdk";
import { demarrerFausseApi, type ReponseFausse, type Scenario } from "./fausse-api.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { MODELE } from "./repondre.ts";
import { creerClient } from "./client.ts";

// Ce que fait le SDK quand l’API répond mal, essayé contre une fausse API locale
// (clé factice, rien de facturé) : il réessaie seul ce qui peut passer, et lève
// une erreur typée pour le reste. Puis la même requête, vers la vraie API.
//   npm run erreurs-api
const requete = {
  model: MODELE,
  max_tokens: 1000,
  system: construirePromptSysteme(chargerBoutique("atelier-lumen")),
  messages: [{ role: "user" as const, content: "Bonjour, vous livrez en Belgique ?" }],
  output_config: { effort: "low" as const },
};

// Les réponses de la fausse API
const surcharge: ReponseFausse = { erreur: { statut: 529, type: "overloaded_error", message: "Overloaded" } };
const panne: ReponseFausse = { erreur: { statut: 500, type: "api_error", message: "Internal server error" } };
const invalide: ReponseFausse = {
  erreur: { statut: 400, type: "invalid_request_error", message: "max_tokens: must be greater than 0" },
};
const reponse: ReponseFausse = {
  message: { content: [{ type: "text", text: "Oui, nous livrons en Belgique." }], stop_reason: "end_turn" },
};

type Appel = (client: Anthropic) => Promise<Anthropic.Message>;
const creer: Appel = (client) => client.messages.create(requete);

async function essayer(titre: string, scenario: Scenario, options: ClientOptions = {}, appel = creer) {
  console.log(`\n${titre}`);
  const api = await demarrerFausseApi(scenario, { port: 3200 });
  // La fausse API, avec une clé factice. logLevel « info » : le SDK écrit une
  // ligne à chaque nouvelle tentative.
  const client = creerClient({ baseURL: api.url, apiKey: "cle-factice", logLevel: "info", ...options });
  const debut = performance.now();
  const apres = () => `${api.requetes.length} requête(s), ${((performance.now() - debut) / 1000).toFixed(1)} s`;
  try {
    const message = await appel(client);
    console.log(`→ Réponse après ${apres()} : stop_reason ${message.stop_reason}`);
  } catch (erreur) {
    // La classe de l’erreur dit le cas ; status, type et requestID le détaillent
    if (!(erreur instanceof Anthropic.APIError)) throw erreur;
    console.log(
      `→ ${erreur.constructor.name} après ${apres()} : status ${erreur.status}, type ${erreur.type}, requestID ${erreur.requestID}`,
    );
  } finally {
    await api.fermer();
  }
}

await essayer("1. Une surcharge passagère : 529, puis 500, puis la réponse", [surcharge, panne, reponse]);
await essayer("2. Une surcharge qui dure : 529 à chaque requête", [surcharge]);
await essayer("3. La même, sans nouvelle tentative (maxRetries: 0)", [surcharge], { maxRetries: 0 });
await essayer("4. Une API qui tarde 5 s, avec un timeout de 2 s et une nouvelle tentative", [{ ...reponse, delai: 5000 }], {
  timeout: 2000,
  maxRetries: 1,
});
await essayer("5. Une requête invalide : 400, jamais refaite", [invalide]);
await essayer(
  "6. Une surcharge en plein flux : la réponse a commencé, le SDK ne la refait pas",
  [{ ...reponse, erreurEnCours: { type: "overloaded_error", message: "Overloaded" } }],
  {},
  (client) => client.messages.stream(requete).finalMessage(),
);

// La même requête, vers la vraie API : clé et adresse par défaut
console.log("\n7. La vraie API");
const debut = performance.now();
const message = await creerClient().messages.create(requete);
const texte = message.content.flatMap((bloc) => (bloc.type === "text" ? [bloc.text] : [])).join("");
console.log(`→ Réponse en ${((performance.now() - debut) / 1000).toFixed(1)} s, request-id ${message._request_id}`);
console.log(`  stop_reason ${message.stop_reason} : « ${texte} »`);
