import Anthropic from "@anthropic-ai/sdk";
import { demarrerFausseApi, type ReponseFausse } from "./fausse-api.ts";
import { MODELE } from "./repondre.ts";
import { MODELE_TRI } from "./tri.ts";
import { creerClient } from "./client.ts";

// Les limites de débit du compte, lues dans les en-têtes de deux vraies
// réponses (Iris et le tri : chaque modèle a les siennes), puis une limite
// atteinte, simulée par la fausse API : le SDK attend le temps que dit
// retry-after, et refait la requête.
//   npm run limites
const anthropic = creerClient();

for (const modele of [MODELE, MODELE_TRI]) {
  // withResponse() rend la réponse HTTP avec le message : ses en-têtes compris
  const { data: message, response } = await anthropic.messages
    .create({
      model: modele,
      max_tokens: 200,
      messages: [{ role: "user", content: "Bonjour !" }],
      output_config: { effort: "low" },
    })
    .withResponse();
  console.log(`\n${modele}, request-id ${response.headers.get("request-id")}`);
  for (const [nom, valeur] of response.headers) {
    if (nom.startsWith("anthropic-ratelimit-")) console.log(`  ${nom}: ${valeur}`);
  }
  console.log(`  usage : ${message.usage.input_tokens} jetons en entrée, ${message.usage.output_tokens} en sortie`);
}

// Une limite atteinte : 429, avec le délai à attendre, en secondes
const limite: ReponseFausse = {
  erreur: { statut: 429, type: "rate_limit_error", message: "Rate limit exceeded" },
  entetes: { "retry-after": "3" },
};
const reponse: ReponseFausse = {
  message: { content: [{ type: "text", text: "Bonjour ! Que puis-je pour vous ?" }], stop_reason: "end_turn" },
};
const requete = { model: MODELE, max_tokens: 200, messages: [{ role: "user" as const, content: "Bonjour !" }] };

console.log("\nUne limite atteinte : 429 avec retry-after: 3, puis la réponse");
let api = await demarrerFausseApi([limite, reponse], { port: 3200 });
let debut = performance.now();
const message = await creerClient({ baseURL: api.url, apiKey: "cle-factice", logLevel: "info" }).messages.create(requete);
console.log(`→ stop_reason ${message.stop_reason} après ${((performance.now() - debut) / 1000).toFixed(1)} s`);
await api.fermer();

console.log("\nLa même, sans nouvelle tentative (maxRetries: 0) : le code lit retry-after lui-même");
api = await demarrerFausseApi([limite], { port: 3200 });
debut = performance.now();
try {
  await creerClient({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 }).messages.create(requete);
} catch (erreur) {
  if (!(erreur instanceof Anthropic.RateLimitError)) throw erreur;
  console.log(`→ RateLimitError, status ${erreur.status}, retry-after ${erreur.headers.get("retry-after")} s`);
}
await api.fermer();
