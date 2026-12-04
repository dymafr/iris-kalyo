import { boucleAgent } from "./agent.ts";
import { calculerCout } from "./cout.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { MODELE } from "./repondre.ts";

// Deux demandes qui tournent mal, et ce que la boucle en fait : la commande d’un
// autre client, puis une demande qui atteint le plafond de tours, abaissé à 1.
// Le back-office doit tourner : npm run kalyo-shop
//   npm run garde-fous
const session = { boutique: "atelier-lumen", client: "lea" };
const systeme = construirePromptSysteme(chargerBoutique(session.boutique));

async function essayer(titre: string, question: string, maxTours?: number) {
  console.log(`\n${titre}\nClient ${session.client} : « ${question} »`);
  const { tours, messages } = await boucleAgent(
    {
      model: MODELE,
      max_tokens: 16000,
      system: systeme,
      messages: [{ role: "user", content: question }],
      output_config: { effort: "low" },
    },
    session,
    { maxTours },
  );

  // Ce qui suit la question : les appels de Claude, leurs résultats, sa réponse
  for (const { content } of messages.slice(1)) {
    if (typeof content === "string") continue;
    for (const bloc of content) {
      if (bloc.type === "tool_use") console.log(`  tool_use     ${bloc.name} ${JSON.stringify(bloc.input)}`);
      if (bloc.type === "tool_result") {
        console.log(`  tool_result  ${bloc.is_error ? "is_error: true, " : ""}${String(bloc.content).slice(0, 150)}`);
      }
      if (bloc.type === "text") console.log(`  text         ${bloc.text}`);
    }
  }
  const cout = tours.reduce((total, tour) => total + calculerCout(MODELE, tour.usage), 0);
  console.log(`  ${tours.length} tour(s), ${cout.toFixed(6)} $`);
}

await essayer("1. La commande d’un autre client", "Bonjour, où en est ma commande KS-104950 ?");
await essayer(
  "2. Le plafond : les appels d’un seul tour exécutés",
  "Bonjour, où en sont toutes mes commandes ? Et qu’est-ce que je peux encore renvoyer ?",
  1,
);
