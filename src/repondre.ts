import Anthropic from "@anthropic-ai/sdk";
import {
  enregistrerEchange,
  enregistrerResume,
  lireConversation,
  lireResume,
} from "./conversations.ts";
import { avecResultats, chercherProduits, type Produit } from "./catalogue.ts";
import { avecDocuments, blocsDocuments } from "./documents.ts";
import { type Preparation, preparerMessages } from "./historique.ts";
import { avecPiece, type Piece, texteAvecPiece } from "./pieces.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { consigneDeSuite, type Suite } from "./router.ts";
import { numeroterSources, type Source } from "./sources.ts";

export const MODELE = "claude-opus-5-5";
const anthropic = new Anthropic();

// Un message reçu dans le chat d’une boutique
export interface Demande {
  boutique: string;
  client: string;
  question: string;
  piece?: Piece; // une facture en PDF, par exemple
}

// Le texte d’une réponse, sans les blocs de réflexion
export function texteDe(message: Anthropic.Message): string {
  return message.content
    .filter((bloc) => bloc.type === "text")
    .map((bloc) => bloc.text)
    .join("");
}

// Ce que l’appelant reçoit pendant la réponse
export interface Ecoute {
  surTexte: (texte: string) => void; // chaque morceau de texte, dès qu’il arrive
  surSources?: (sources: Source[]) => void; // les sources d’un passage cité, à sa fin
  signal?: AbortSignal; // quand il est déclenché, le flux vers l’API s’arrête
}

// Répond à un client en direct. À la fin, l’échange rejoint la conversation
// enregistrée. Le terminal et le serveur du widget appellent tous deux cette
// fonction. La suite décidée par le tri entre dans le prompt de cette réponse.
export async function repondreEnDirect(
  { boutique, client, question, piece }: Demande,
  suite: Suite,
  { surTexte, surSources, signal }: Ecoute,
): Promise<{ message: Anthropic.Message; preparation: Preparation; produits: Produit[] }> {
  const consigne = consigneDeSuite(suite);
  const systeme =
    construirePromptSysteme(chargerBoutique(boutique)) +
    (consigne ? `\n\n<suite>\n${consigne}\n</suite>` : "");

  // Une conversation trop longue est résumée avant l’envoi
  const preparation = await preparerMessages(
    {
      modele: MODELE,
      systeme,
      historique: lireConversation(boutique, client),
      resume: lireResume(boutique, client),
    },
    question,
  );
  if (preparation.nouveauResume) {
    enregistrerResume(boutique, client, preparation.nouveauResume);
  }

  // Une question produit : les quelques fiches du catalogue qui y répondent
  // le mieux, trouvées sans appel à l’API, rejoignent la question
  const produits = suite.type === "reponse" && suite.catalogue ? chercherProduits(boutique, question) : [];

  // Les documents de la boutique s’ajoutent ensuite, en tête, et la pièce
  // jointe avec la question : la limite de l’historique porte sur la
  // conversation, pas sur eux
  const messages = avecDocuments(
    blocsDocuments(boutique),
    avecResultats(produits, avecPiece(piece, preparation.messages)),
  );

  const stream = anthropic.messages.stream(
    {
      model: MODELE,
      max_tokens: 16000,
      system: systeme,
      messages,
      output_config: { effort: "low" },
      // Le cache automatique : l’API place un point de cache sur le dernier
      // bloc, et le déplace à chaque message. Toute la conversation déjà
      // envoyée se relit dans le cache, pendant 5 minutes.
      cache_control: { type: "ephemeral" },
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

  // Un passage qui s’appuie sur les documents forme son propre bloc de texte,
  // avec ses citations : à la fin du bloc, chaque passage cité reçoit un numéro
  const numeroter = numeroterSources();
  stream.on("contentBlock", (bloc) => {
    if (bloc.type === "text" && bloc.citations?.length) surSources?.(numeroter(bloc.citations));
  });

  try {
    // finalMessage attend la fin du flux et rend le message complet, usage compris
    const message = await stream.finalMessage();
    enregistrerEchange(boutique, client, texteAvecPiece(question, piece), texteDe(message));
    return { message, preparation, produits };
  } catch (erreur) {
    // Interrompue : le client a déjà lu le début, il entre dans l’historique
    if (erreur instanceof Anthropic.APIUserAbortError && texteRecu) {
      enregistrerEchange(boutique, client, texteAvecPiece(question, piece), `${texteRecu} […]`);
    }
    throw erreur;
  }
}
