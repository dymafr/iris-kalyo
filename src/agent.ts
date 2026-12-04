import Anthropic from "@anthropic-ai/sdk";
import type { MessageStream } from "@anthropic-ai/sdk/lib/MessageStream";
import type { Session } from "./back-office.ts";
import { executerOutil, OUTILS } from "./outils-iris.ts";

const anthropic = new Anthropic();

// Ce que l’appelant peut donner à la boucle
export interface Options {
  ecouter?: (flux: MessageStream) => void; // le flux de chaque tour, pour y écouter le texte
  signal?: AbortSignal;
}

// La boucle d’un agent, écrite à la main. Claude répond ; s’il demande des
// outils (stop_reason « tool_use »), le code les exécute et lui renvoie leurs
// résultats, et Claude reprend. Elle s’arrête dès que Claude ne demande plus
// d’outil : réponse finie (end_turn), mais aussi réponse coupée (max_tokens) ou
// refusée (refusal), dont on n’exécute rien.
// Elle rend la dernière réponse de Claude, celle de chaque tour, et toute la
// conversation.
export async function boucleAgent(
  requete: Omit<Anthropic.MessageCreateParamsNonStreaming, "tools">,
  session: Session,
  { ecouter, signal }: Options = {},
): Promise<{ message: Anthropic.Message; tours: Anthropic.Message[]; messages: Anthropic.MessageParam[] }> {
  const messages = [...requete.messages];
  const tours: Anthropic.Message[] = [];
  for (;;) {
    // Les mêmes outils à chaque tour
    const flux = anthropic.messages.stream({ ...requete, tools: OUTILS, messages }, { signal });
    ecouter?.(flux);
    const message = await flux.finalMessage();
    tours.push(message);

    // La réponse rejoint la conversation telle quelle, blocs de réflexion
    // compris : l’API les vérifie au tour suivant
    messages.push({ role: "assistant", content: message.content });
    if (message.stop_reason !== "tool_use") return { message, tours, messages };

    // Claude peut demander plusieurs outils dans une même réponse : le code les
    // exécute en même temps. Chaque appel reçoit son résultat, et tous repartent
    // ensemble, dans un seul message du côté user.
    const appels = message.content.filter((bloc) => bloc.type === "tool_use");
    const resultats = await Promise.all(appels.map((appel) => executerOutil(appel, session)));
    messages.push({ role: "user", content: resultats });
  }
}
