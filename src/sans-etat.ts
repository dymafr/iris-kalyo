import Anthropic from "@anthropic-ai/sdk";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { creerClient } from "./client.ts";

// L’API ne garde rien d’un appel à l’autre : chaque requête doit porter toute
// la conversation. Ce script le montre en trois appels.
//   npm run sans-etat

const MODELE = "claude-opus-5-5";
const PROMPT_SYSTEME = construirePromptSysteme(chargerBoutique("atelier-lumen"));
const client = creerClient();

// Envoie une conversation à Iris et renvoie le texte de sa réponse
async function demander(messages: Anthropic.MessageParam[]): Promise<string> {
  console.log(`Envoi de ${messages.length} message(s) : ${messages.map((m) => m.role).join(", ")}`);
  const reponse = await client.messages.create({
    model: MODELE,
    max_tokens: 16000,
    system: PROMPT_SYSTEME,
    messages,
  });
  const texte = reponse.content
    .filter((bloc) => bloc.type === "text")
    .map((bloc) => bloc.text)
    .join("");
  console.log(`Iris : ${texte}\n`);
  return texte;
}

const presentation =
  "Bonjour, je m’appelle Léa. J’ai commandé hier la suspension Halo, commande KS-104823.";
const relance = "Elle arrivera quand, à votre avis ?";

// 1. La cliente se présente
const premiereReponse = await demander([{ role: "user", content: presentation }]);

// 2. Sa relance, envoyée seule : pour l’API, c’est une nouvelle conversation
await demander([{ role: "user", content: relance }]);

// 3. La même relance, précédée de l’historique : les tours de parole
// alternent user (la cliente) et assistant (Iris), en commençant par user
await demander([
  { role: "user", content: presentation },
  { role: "assistant", content: premiereReponse },
  { role: "user", content: relance },
]);
