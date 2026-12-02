import Anthropic from "@anthropic-ai/sdk";
import { enregistrerEchange, lireConversation } from "./conversations.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";

export const MODELE = "claude-opus-5-5";
const anthropic = new Anthropic();

// Un message reçu dans le chat d’une boutique
export interface Demande {
  boutique: string;
  client: string;
  question: string;
}

// Le texte d’une réponse, sans les blocs de réflexion
export function texteDe(message: Anthropic.Message): string {
  return message.content
    .filter((bloc) => bloc.type === "text")
    .map((bloc) => bloc.text)
    .join("");
}

// Répond à un client en direct : surTexte reçoit chaque morceau de texte dès
// qu’il arrive. À la fin, l’échange rejoint la conversation enregistrée.
// Le terminal et le serveur du widget appellent tous deux cette fonction.
// Quand signal est déclenché, le flux vers l’API s’arrête.
export async function repondreEnDirect(
  { boutique, client, question }: Demande,
  surTexte: (texte: string) => void,
  signal?: AbortSignal,
): Promise<Anthropic.Message> {
  const stream = anthropic.messages.stream(
    {
      model: MODELE,
      max_tokens: 16000,
      system: construirePromptSysteme(chargerBoutique(boutique)),
      messages: [...lireConversation(boutique, client), { role: "user", content: question }],
      output_config: { effort: "low" },
    },
    // Les options de la requête : le signal qui permet de l’interrompre
    { signal },
  );

  // L’événement text du SDK ne transmet que les morceaux de texte
  let texteRecu = "";
  stream.on("text", (texte) => {
    texteRecu += texte;
    surTexte(texte);
  });

  try {
    // finalMessage attend la fin du flux et rend le message complet, usage compris
    const reponse = await stream.finalMessage();
    enregistrerEchange(boutique, client, question, texteDe(reponse));
    return reponse;
  } catch (erreur) {
    // Interrompue : le client a déjà lu le début, il entre dans l’historique
    if (erreur instanceof Anthropic.APIUserAbortError && texteRecu) {
      enregistrerEchange(boutique, client, question, `${texteRecu} […]`);
    }
    throw erreur;
  }
}
