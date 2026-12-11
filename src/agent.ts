import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessageStream } from "@anthropic-ai/sdk/lib/BetaMessageStream";
import type { BetaRunnableTool } from "@anthropic-ai/sdk/lib/tools/BetaRunnableTool";
import type { BetaToolRunnerParams, BetaToolUnion } from "@anthropic-ai/sdk/resources/beta/messages";
import type { Session } from "./back-office.ts";
import { type EvenementOutil, outilsIris } from "./outils-iris.ts";
import { creerClient } from "./client.ts";
import { fileDesReponses, observerLimites } from "./file-attente.ts";

export type { EvenementOutil };

// Le SDK réessaie seul, deux fois par défaut, une requête qui échoue par
// surcharge, panne, limite de débit ou délai dépassé, en attendant un peu plus
// à chaque fois. timeout : le délai d’attente d’une requête, 10 minutes par
// défaut ; pour une réponse en flux, il court jusqu’à ses en-têtes. Un client
// du chat n’attend pas si longtemps.
// fetch : chaque réponse passe sous les yeux de la file d’attente du chat
// (src/file-attente.ts), qui apprend ainsi chaque 429, même réessayé
const anthropic = creerClient({ timeout: 30_000, fetch: observerLimites(fileDesReponses) });

// Les appels d’outils de MAX_TOURS réponses au plus sont exécutés
export const MAX_TOURS = 5;

// Ce que l’appelant peut donner à la boucle
export interface Options {
  ecouter?: (flux: BetaMessageStream) => void; // le flux de chaque tour, pour y écouter le texte
  surOutil?: (evenement: EvenementOutil) => void; // chaque appel d’outil, à son début et à sa fin
  signal?: AbortSignal;
  maxTours?: number;
  // Les outils que le runner exécute : ceux d’Iris par défaut, ceux du serveur
  // MCP du back-office (src/outils-mcp.ts), ou aucun quand l’API appelle
  // elle-même ce serveur (le connecteur MCP)
  outils?: BetaRunnableTool[];
}

// Au-delà du plafond, un appel n’est plus exécuté : il reçoit une erreur, que
// le prompt système apprend à Claude à traiter (conclure sans autre outil). Les
// outils restent dans la requête : les retirer invaliderait le cache et la
// réflexion déjà écrite.
const plafondAtteint = (appel: Anthropic.Beta.BetaToolUseBlock): Anthropic.Beta.BetaToolResultBlockParam => ({
  type: "tool_result",
  tool_use_id: appel.id,
  is_error: true,
  content: "plafond_atteint : limite d’appels d’outils atteinte pour cette réponse, cet appel n’a pas été exécuté.",
});

// La boucle d’Iris, confiée au Tool Runner du SDK. Il envoie la requête ; si
// Claude demande des outils (stop_reason « tool_use »), il les exécute, en même
// temps, lui renvoie leurs résultats dans un seul message, et recommence. Il
// s’arrête dès que Claude ne demande plus d’outil : réponse finie (end_turn),
// coupée (max_tokens) ou refusée (refusal), dont il n’exécute rien.
// Le code garde la main à chaque tour, dans le corps de la boucle : il y écoute
// le flux et, au-delà du plafond, répond lui-même aux appels.
// Elle rend la dernière réponse de Claude, celle de chaque tour, et toute la
// conversation. Les outils de la requête, ceux d’Anthropic, rejoignent ceux
// d’Iris : l’API les exécute elle-même, le runner n’en voit que les résultats.
export async function boucleAgent(
  requete: Omit<BetaToolRunnerParams, "tools"> & { tools?: BetaToolUnion[] },
  session: Session,
  { ecouter, surOutil, signal, maxTours = MAX_TOURS, outils = outilsIris(session, surOutil) }: Options = {},
): Promise<{
  message: Anthropic.Beta.BetaMessage;
  tours: Anthropic.Beta.BetaMessage[];
  messages: Anthropic.Beta.BetaMessageParam[];
}> {
  const runner = anthropic.beta.messages.toolRunner(
    {
      ...requete,
      // Les outils d’Iris, définition et exécution, pour le client de la session,
      // puis ceux de la requête, simples définitions : ceux d’Anthropic, et
      // l’ensemble d’outils du connecteur MCP (mcp_toolset)
      tools: [...outils, ...(requete.tools ?? [])],
      // Chaque tour est un flux, qu’on écoute comme au chapitre 7. Sauf une
      // requête sans sortie (max_tokens à 0, le préchauffage du cache) : l’API
      // n’accepte pas de flux pour elle.
      stream: requete.max_tokens !== 0,
      // Le runner passe par défaut par un fil de messages (message threads, en
      // bêta) : le serveur garde la conversation, et chaque tour n’envoie que les
      // nouveaux messages. Iris garde la requête du chapitre 7 : toute la
      // conversation à chaque tour, avec le même cache.
      thread: false,
      // Le garde-fou du runner : il n’envoie jamais plus de requêtes que ça,
      // même si Claude demande encore des outils
      max_iterations: maxTours + 2,
    },
    { signal },
  );

  const tours: Anthropic.Beta.BetaMessage[] = [];
  for await (const tour of runner) {
    let message: Anthropic.Beta.BetaMessage;
    if ("finalMessage" in tour) {
      ecouter?.(tour);
      message = await tour.finalMessage();
    } else {
      message = tour;
    }
    tours.push(message);

    // Au-delà du plafond, le code répond lui-même aux appels de ce tour. Dès
    // qu’on lui donne des messages, le runner n’ajoute plus rien de lui-même :
    // il n’exécute aucun outil, et envoie la conversation telle quelle.
    if (message.stop_reason === "tool_use" && tours.length > maxTours) {
      const appels = message.content.filter((bloc) => bloc.type === "tool_use");
      runner.pushMessages(
        { role: "assistant", content: message.content },
        { role: "user", content: appels.map(plafondAtteint) },
      );
    }
  }

  // max_iterations atteint alors que Claude demandait encore des outils
  const message = tours.at(-1);
  if (!message || message.stop_reason === "tool_use") {
    throw new Error(`Claude demande encore des outils après ${maxTours} tours`);
  }
  return { message, tours, messages: runner.params.messages };
}
