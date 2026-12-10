import Anthropic from "@anthropic-ai/sdk";
import type { Session } from "./back-office.ts";
import { executerOutil, OUTILS } from "./outils-iris.ts";
import { creerClient } from "./client.ts";

const anthropic = creerClient();

// La boucle du chapitre 7, écrite à la main, gardée pour la comparer au Tool
// Runner du SDK (npm run comparer-boucles). Sans flux ni événements d’outils :
// seulement les tours et le plafond.
const plafondAtteint = (appel: Anthropic.ToolUseBlock): Anthropic.ToolResultBlockParam => ({
  type: "tool_result",
  tool_use_id: appel.id,
  is_error: true,
  content: "plafond_atteint : limite d’appels d’outils atteinte pour cette réponse, cet appel n’a pas été exécuté.",
});

export async function boucleALaMain(
  requete: Omit<Anthropic.MessageCreateParamsNonStreaming, "tools">,
  session: Session,
  maxTours = 5,
): Promise<{ message: Anthropic.Message; tours: Anthropic.Message[]; messages: Anthropic.MessageParam[] }> {
  const messages = [...requete.messages];
  const tours: Anthropic.Message[] = [];
  for (;;) {
    const message = await anthropic.messages.stream({ ...requete, tools: OUTILS, messages }).finalMessage();
    tours.push(message);
    messages.push({ role: "assistant", content: message.content });
    if (message.stop_reason !== "tool_use") return { message, tours, messages };

    const appels = message.content.filter((bloc) => bloc.type === "tool_use");
    if (tours.length > maxTours + 1) throw new Error(`Claude demande encore des outils après ${maxTours} tours`);
    const resultats =
      tours.length > maxTours
        ? appels.map(plafondAtteint)
        : await Promise.all(appels.map((appel) => executerOutil(appel, session)));
    messages.push({ role: "user", content: resultats });
  }
}
