import Anthropic from "@anthropic-ai/sdk";

// Les fils de messages (message threads, en bêta) : l’API garde la
// conversation sur ses serveurs, sous l’ID de la dernière réponse. Chaque tour
// suivant n’envoie que ses nouveaux messages et cet ID, sans prompt système ni
// outils. Un fil est éphémère : prévoir qu’il expire 5 minutes après la
// dernière réponse, une heure au plus. Iris ne s’en sert pas dans son chat :
// les fils refusent le nettoyage du contexte (clear_tool_uses) et les blocs de
// compaction signés, qu’elle utilise. npm run fil mesure ce qu’ils changent.
export const BETA_FIL = "message-threads-2026-08-12";

type Requete = Omit<Anthropic.Beta.MessageCreateParamsStreaming, "messages" | "thread" | "stream">;

// Un fil vu du code : notre copie de toute la conversation (elle reste la
// référence) et l’ID de la réponse à continuer
export interface Fil {
  messages: Anthropic.Beta.BetaMessageParam[];
  precedent: string | null;
}

export function nouveauFil(): Fil {
  return { messages: [], precedent: null };
}

// Envoie un tour en flux. Avec un fil : le premier tour le crée avec toute la
// conversation ; les suivants le continuent avec les seuls nouveaux messages.
// Si l’API ne peut plus le continuer (thread_not_found : fil expiré, perdu…),
// on renvoie toute la conversation de notre copie dans un nouveau fil.
export async function tourSurLeFil(
  anthropic: Anthropic,
  requete: Requete,
  fil: Fil,
  nouveaux: Anthropic.Beta.BetaMessageParam[],
  { surTexte }: { surTexte?: (texte: string) => void } = {},
): Promise<{ message: Anthropic.Beta.BetaMessage; rejoue: boolean }> {
  const betas = [...(requete.betas ?? []), BETA_FIL];
  const envoyer = async (params: Anthropic.Beta.MessageCreateParamsStreaming) => {
    const flux = anthropic.beta.messages.stream(params);
    if (surTexte) flux.on("text", surTexte);
    return flux.finalMessage();
  };
  const creer = () => envoyer({ ...requete, betas, messages: [...fil.messages, ...nouveaux], thread: { type: "create" }, stream: true });

  let message: Anthropic.Beta.BetaMessage;
  let rejoue = false;
  if (fil.precedent === null) {
    message = await creer();
  } else {
    // system et tools ne se renvoient pas sur un fil : il garde ceux du premier tour
    const { system: _system, tools: _tools, ...fixes } = requete;
    try {
      message = await envoyer({ ...fixes, betas, messages: nouveaux, thread: { type: "continue", previous_message_id: fil.precedent }, stream: true });
    } catch (erreur) {
      if (!(erreur instanceof Anthropic.ThreadNotFoundError)) throw erreur;
      message = await creer();
      rejoue = true;
    }
  }
  if (message.stop_reason === "refusal") {
    // Un fil refusé ne se continue pas : le tour refusé sort de notre copie, et
    // le prochain tour recrée un fil sans lui
    fil.precedent = null;
  } else {
    fil.messages.push(...nouveaux, { role: "assistant", content: message.content });
    // Une réponse écrite par un modèle de repli n’est pas gardée dans le fil :
    // le prochain tour en recrée un avec toute la conversation
    const repli = message.usage.iterations?.some((tentative) => tentative.type === "fallback_message");
    fil.precedent = repli ? null : message.id;
  }
  return { message, rejoue };
}
