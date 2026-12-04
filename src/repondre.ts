import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessageStream } from "@anthropic-ai/sdk/lib/BetaMessageStream";
import { boucleAgent, type EvenementOutil } from "./agent.ts";
import {
  enregistrerCompaction,
  enregistrerEchange,
  lireCompaction,
  lireConversation,
} from "./conversations.ts";
import { avecResultats, chercherProduits, type Produit } from "./catalogue.ts";
import { avecDocuments, blocsDocuments } from "./documents.ts";
import { avecCompaction, BETA_COMPACTION, type Preparation, preparerMessages } from "./historique.ts";
import { EXECUTION_CODE, LECTURE_PAGE, RECHERCHE_WEB } from "./outils-anthropic.ts";
import { type Appel, outilsIris } from "./outils-iris.ts";
import { avecPiece, type Piece, texteAvecPiece } from "./pieces.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { consigneDeSuite, type Suite } from "./router.ts";
import { numeroterSources, type Source } from "./sources.ts";

export const MODELE = "claude-opus-5-5";

// Les outils d’Anthropic, à côté de ceux d’Iris : la recherche web, la lecture
// de la page de suivi du transporteur, et l’exécution de code
const OUTILS_ANTHROPIC = [RECHERCHE_WEB, LECTURE_PAGE, EXECUTION_CODE];

// Ce que lit le client quand Claude refuse de répondre
export const MESSAGE_REFUS =
  "Je ne peux pas répondre à cette demande telle qu’elle est formulée. Reformulez-la, ou demandez à parler à un conseiller de la boutique.";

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
  surOutil?: (evenement: EvenementOutil) => void; // un appel d’outil, à son début et à sa fin
  signal?: AbortSignal; // quand il est déclenché, le flux vers l’API s’arrête
}

// Répond à un client en direct, avec ses outils : la réponse peut prendre
// plusieurs tours. À la fin, l’échange rejoint la conversation enregistrée. Le
// terminal et le serveur du widget appellent tous deux cette fonction. La suite
// décidée par le tri entre dans le prompt de cette réponse.
export async function repondreEnDirect(
  { boutique, client, question, piece }: Demande,
  suite: Suite,
  { surTexte, surSources, surOutil, signal }: Ecoute,
): Promise<{
  message: Anthropic.Beta.BetaMessage;
  tours: Anthropic.Beta.BetaMessage[];
  preparation: Preparation;
  produits: Produit[];
}> {
  const consigne = consigneDeSuite(suite);
  const systeme =
    construirePromptSysteme(chargerBoutique(boutique)) +
    (consigne ? `\n\n<suite>\n${consigne}\n</suite>` : "");

  // Une conversation trop longue est compactée par l’API avant l’envoi
  const preparation = await preparerMessages(
    {
      modele: MODELE,
      systeme,
      outils: [...outilsIris({ boutique, client }), ...OUTILS_ANTHROPIC],
      historique: lireConversation(boutique, client),
      compaction: lireCompaction(boutique, client),
    },
    question,
  );
  if (preparation.nouvelleCompaction) {
    enregistrerCompaction(boutique, client, preparation.nouvelleCompaction);
  }

  // Une question produit : les quelques fiches du catalogue qui y répondent
  // le mieux, trouvées sans appel à l’API, rejoignent la question
  const produits = suite.type === "reponse" && suite.catalogue ? chercherProduits(boutique, question) : [];

  // Les documents de la boutique s’ajoutent ensuite, en tête, et la pièce
  // jointe avec la question : la limite de l’historique porte sur la
  // conversation, pas sur eux. Le bloc de compaction, s’il y en a un, passe
  // devant tout : l’API l’exige en premier. Les documents le suivent, et leur
  // cache devient propre à cette conversation.
  const messages = avecCompaction(
    preparation.bloc,
    avecDocuments(blocsDocuments(boutique), avecResultats(produits, avecPiece(piece, preparation.messages))),
  );

  // Chaque tour de la boucle a son flux : on y écoute le texte, les citations
  // et les outils d’Anthropic
  let texteRecu = "";
  const numeroter = numeroterSources();
  const appelsServeur = new Map<string, Appel>();
  const ecouter = (flux: BetaMessageStream) => {
    // L’événement text du SDK ne transmet que les morceaux de texte. Le texte
    // d’un nouveau tour commence un nouveau paragraphe.
    let debutDuTour = true;
    flux.on("text", (texte) => {
      const morceau = debutDuTour && texteRecu ? `\n\n${texte}` : texte;
      debutDuTour = false;
      texteRecu += morceau;
      surTexte(morceau);
    });

    // Un passage qui s’appuie sur les documents forme son propre bloc de texte,
    // avec ses citations : à la fin du bloc, chaque passage cité reçoit un numéro
    flux.on("contentBlock", (bloc) => {
      if (bloc.type === "text" && bloc.citations?.length) surSources?.(numeroter(bloc.citations));
      // Un outil d’Anthropic s’exécute pendant le flux : son appel complet
      // (server_tool_use), puis son résultat, qui porte l’identifiant de l’appel.
      // Le texte qui suit un résultat commence un nouveau paragraphe.
      if (bloc.type === "server_tool_use") {
        appelsServeur.set(bloc.id, bloc);
        surOutil?.({ etat: "debut", appel: bloc });
      } else if ("tool_use_id" in bloc) {
        const appel = appelsServeur.get(bloc.tool_use_id);
        if (appel) surOutil?.({ etat: "fin", appel });
        debutDuTour = true;
      }
    });
  };

  try {
    // La boucle rend la dernière réponse et celle de chaque tour, usage compris
    const { message, tours } = await boucleAgent(
      {
        model: MODELE,
        // Trois phrases suffisent : 2 000 jetons laissent de la marge à la
        // réflexion, et bornent la sortie d’un tour à 0,04 $
        max_tokens: 2000,
        system: systeme,
        messages,
        output_config: { effort: "low" },
        tools: OUTILS_ANTHROPIC,
        // Pas de tool_choice : Claude Opus 5.5 n’accepte que auto, le choix par
        // défaut, et none. Les consignes du prompt le guident vers ses outils.
        // Le cache automatique : l’API place un point de cache sur le dernier
        // bloc, et le déplace à chaque message. Toute la conversation déjà
        // envoyée se relit dans le cache, pendant 5 minutes.
        cache_control: { type: "ephemeral" },
        // Le nettoyage du contexte (bêta), en garde-fou : si une réponse enchaîne
        // assez d’outils pour dépasser 100 000 jetons en entrée (une réponse qui
        // lit la page du transporteur et calcule en reste loin, même en
        // additionnant les requêtes internes de ces outils), l’API retire les plus
        // anciens résultats d’outils, et n’en garde que les trois derniers. Chaque
        // nettoyage invalide le cache qui suit : il ne se fait que s’il retire au
        // moins 5 000 jetons. suivre_commande reste : web_fetch ne lit que
        // l’adresse que ce résultat donne.
        context_management: {
          edits: [
            {
              type: "clear_tool_uses_20250919",
              trigger: { type: "input_tokens", value: 100_000 },
              keep: { type: "tool_uses", value: 3 },
              clear_at_least: { type: "input_tokens", value: 5_000 },
              exclude_tools: ["suivre_commande"],
            },
          ],
        },
        // Le repli côté serveur (bêta) : si Claude Opus 5.5 refuse, l’API refait
        // la requête sur le modèle qu’Anthropic recommande pour ce type de refus,
        // quand il y en a un. Seul un refus le déclenche, pas une surcharge.
        // Les deux autres bêtas : le nettoyage du contexte, et la compaction.
        betas: ["server-side-fallback-2026-07-01", "context-management-2025-06-27", BETA_COMPACTION],
        fallbacks: "default",
      },
      // La session : la boutique et le client, pour les outils
      { boutique, client },
      // Les appels d’outils, et le signal qui permet d’interrompre la requête
      { ecouter, surOutil, signal },
    );
    // Un refus (stop_reason « refusal ») : le texte déjà reçu est à jeter, et
    // l’échange n’entre pas dans l’historique, pour que le tour suivant reparte
    // sans lui
    // Une réponse coupée par max_tokens entre dans l’historique, marquée comme
    // une réponse interrompue
    if (message.stop_reason !== "refusal") {
      const texte = message.stop_reason === "max_tokens" ? `${texteRecu} […]` : texteRecu;
      enregistrerEchange(boutique, client, texteAvecPiece(question, piece), texte);
    }
    return { message, tours, preparation, produits };
  } catch (erreur) {
    // Interrompue : le client a déjà lu le début, il entre dans l’historique
    if (erreur instanceof Anthropic.APIUserAbortError && texteRecu) {
      enregistrerEchange(boutique, client, texteAvecPiece(question, piece), `${texteRecu} […]`);
    }
    throw erreur;
  }
}
