import { creerClient, decrireIdentite } from "./client.ts";

// Quelle identité le code utilise ici, et si Anthropic l’accepte :
//   npm run identite
// Sur un poste, sur le VPS (docker compose exec recepteur npm run identite) ou
// dans GitHub Actions. Rien de secret ne s’affiche : ni clé, ni jeton. La
// preuve est un comptage de jetons, gratuit.

// Le modèle du tri d’Iris : un comptage de jetons est gratuit, quel que soit le modèle
const MODELE = "claude-haiku-5-5";
for (const ligne of decrireIdentite()) console.log(ligne);

try {
  // creerClient refuse une clé laissée à côté des variables de fédération
  const { input_tokens } = await creerClient().messages.countTokens({ model: MODELE, messages: [{ role: "user", content: "Bonjour Iris" }] });
  console.log(`Identité acceptée : ${input_tokens} jetons comptés.`);
} catch (erreur) {
  console.error(`Identité refusée : ${(erreur as Error).message}`);
  process.exitCode = 1;
}
