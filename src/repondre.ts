import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessageStream } from "@anthropic-ai/sdk/lib/BetaMessageStream";
import { boucleAgent, type EvenementOutil } from "./agent.ts";
import {
  enregistrerCompaction,
  enregistrerEchange,
  lireCompaction,
  lireConversation,
} from "./conversations.ts";
import { avecResultats, chercherProduits, dernierEchange, type Produit } from "./catalogue.ts";
import { avecDocuments, blocsDocuments } from "./documents.ts";
import { avecCompaction, BETA_COMPACTION, type Preparation, preparerMessages } from "./historique.ts";
import { EXECUTION_CODE, LECTURE_PAGE, RECHERCHE_WEB } from "./outils-anthropic.ts";
import { APPEL_PROGRAMMATIQUE, type Appel, outilsIris } from "./outils-iris.ts";
import { avecConnecteur, BETA_MCP, connecteurMcp, MCP_KALYO_SHOP_URL, outilsMcpLocaux } from "./outils-mcp.ts";
import { avecPiece, type Piece, texteAvecPiece } from "./pieces.ts";
import { outilsPermis } from "./boutiques.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { enregistrerCout } from "./couts.ts";
import { enregistrerDiagnostic, reponsePrecedente } from "./diagnostic-cache.ts";
import { profilDe } from "./profils.ts";
import { pseudonyme } from "./pseudonyme.ts";
import { consigneDeSuite, type Suite } from "./router.ts";
import { type Effort, maxTokensPour, REGLAGE } from "./reglages.ts";
import { numeroterSources, type Source } from "./sources.ts";

// Le modèle des réponses : Claude Opus 5.5 par défaut ; IRIS_REGLAGE ou
// IRIS_MODELE_REPONSE le changent (src/reglages.ts)
export const MODELE = REGLAGE.modeleReponse;

// La vitesse des réponses : IRIS_VITESSE=rapide passe au fast mode, jusqu’à
// 2,5 fois plus de jetons de sortie par seconde, au double du prix. Le gain
// porte sur les jetons de sortie, y compris la réflexion et les appels d’outils
// écrits avant le premier mot ; une requête rapide ne relit pas le cache d’une
// requête standard. On ne l’active que si npm run latence montre un gain que le
// client voit.
export const VITESSE: "standard" | "fast" = process.env.IRIS_VITESSE === "rapide" ? "fast" : "standard";

// L’effort des réponses : low par défaut, des réponses courtes et rapides.
// IRIS_EFFORT le change (medium est le défaut de Claude Opus 5.5), ou
// IRIS_REGLAGE=qualite (src/reglages.ts) ; npm run latence -- --effort medium
// mesure ce qu’il coûte en temps. Changer l’effort de la requête peut
// invalider le cache (documentation) : on le garde le même dans une
// conversation.
export const EFFORT: Effort = REGLAGE.effortReponse;

// Les outils d’Anthropic, à côté de ceux d’Iris : la recherche web, la lecture
// de la page de suivi du transporteur, et l’exécution de code
export const OUTILS_ANTHROPIC = [RECHERCHE_WEB, LECTURE_PAGE, EXECUTION_CODE];

// Ce que lit le client quand Claude refuse de répondre
export const MESSAGE_REFUS =
  "Je ne peux pas répondre à cette demande telle qu’elle est formulée. Reformulez-la, ou demandez à parler à un conseiller de la boutique.";

// La consigne de suite, après la question du client, dans le dernier message.
// Elle était à la fin du prompt système : elle le changeait à chaque escalade,
// et un prompt système changé invalide le cache du prompt système et de tout
// ce qui le suit, documents de la boutique et messages. Les outils, placés
// avant lui dans le préfixe, ne restent valables que s’ils ont leur propre
// point de cache, ce qui n’est pas le cas d’Iris : tout était réécrit (près de
// 25 000 jetons au prix d’une écriture). Le prompt système reste identique
// d’une réponse à l’autre. Un client ne peut pas faire passer son texte pour une consigne :
// la balise <suite> est retirée de ce qu’il écrit.
export function avecConsigne(consigne: string | undefined, messages: Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  const dernier = messages.at(-1);
  if (!consigne || !dernier || dernier.role !== "user") return messages;
  const blocs: Anthropic.ContentBlockParam[] =
    typeof dernier.content === "string" ? [{ type: "text", text: dernier.content }] : dernier.content;
  const nettoyes = blocs.map((bloc) =>
    bloc.type === "text" ? { ...bloc, text: bloc.text.replaceAll(/<\/?suite>/g, "") } : bloc,
  );
  return [
    ...messages.slice(0, -1),
    { role: "user", content: [...nettoyes, { type: "text", text: `<suite>\n${consigne}\n</suite>` }] },
  ];
}

// La requête d’une réponse d’Iris, sans ses messages : la même pour la
// réponse en direct et pour le préchauffage du cache (src/prechauffer.ts). Tout
// ce qui entre dans le prompt (modèle, prompt système, outils, effort, bêtas,
// nettoyage du contexte) doit y être identique, sinon le préchauffage écrit
// une entrée de cache que les vraies réponses ne liraient jamais.
export function requeteReponse({
  systeme,
  messages,
  utilisateur,
  profil,
  connecteur,
  outilsAnthropic,
  previousMessageId,
  vitesse = VITESSE,
}: {
  systeme: string;
  messages: Anthropic.Beta.BetaMessageParam[];
  utilisateur: string;
  profil: string | undefined;
  connecteur: ReturnType<typeof connecteurMcp> | undefined;
  outilsAnthropic: Anthropic.Beta.BetaToolUnion[];
  previousMessageId: string | null;
  vitesse?: "standard" | "fast";
}) {
  return {
    model: MODELE,
    // Trois phrases suffisent : en effort bas, 2 000 jetons laissent de la
    // marge à la réflexion, et bornent la sortie d’un tour à 0,04 $ ; plus
    // d’effort, plus de réflexion : 16 000 (src/reglages.ts)
    max_tokens: maxTokensPour(EFFORT, 2000),
    system: systeme,
    messages,
    // Le pseudonyme du client (src/pseudonyme.ts) : Anthropic s’en sert
    // pour repérer les abus, sans savoir qui il est
    metadata: { user_id: utilisateur },
    ...(profil && { user_profile_id: profil }),
    output_config: { effort: EFFORT },
    // Le fast mode, seulement s’il est choisi : sans speed, la vitesse standard
    ...(vitesse === "fast" && { speed: "fast" as const }),
    // Le serveur MCP du back-office, et l’ensemble de ses outils, quand
    // l’API l’appelle elle-même
    mcp_servers: connecteur?.mcp_servers,
    tools: connecteur ? [connecteur.toolset, ...outilsAnthropic] : outilsAnthropic,
    // Pas de tool_choice : Claude Opus 5.5 n’accepte que auto, le choix par
    // défaut, et none. Les consignes du prompt le guident vers ses outils.
    // Le cache automatique : l’API place un point de cache sur le dernier
    // bloc, et le déplace à chaque message. Toute la conversation déjà
    // envoyée se relit dans le cache, pendant 5 minutes.
    cache_control: { type: "ephemeral" },
    // Le diagnostic du cache (src/diagnostic-cache.ts) : l’API compare
    // cette requête à celle de la réponse précédente de la conversation
    diagnostics: { previous_message_id: previousMessageId },
    // Le nettoyage du contexte (bêta), en garde-fou : si une réponse enchaîne
    // assez d’outils pour dépasser 100 000 jetons en entrée (une réponse qui
    // lit la page du transporteur et calcule en reste loin, même en
    // additionnant les requêtes internes de ces outils), l’API retire les plus
    // anciens résultats d’outils, et n’en garde que les trois derniers. Chaque
    // nettoyage invalide le cache qui suit : il ne se fait que s’il retire au
    // moins 5 000 jetons. suivre_commande reste : web_fetch ne lit que
    // l’adresse que ce résultat donne (sans objet avec le connecteur).
    context_management: {
      edits: [
        {
          type: "clear_tool_uses_20250919",
          trigger: { type: "input_tokens", value: 100_000 },
          keep: { type: "tool_uses", value: 3 },
          clear_at_least: { type: "input_tokens", value: 5_000 },
          exclude_tools: connecteur ? undefined : ["suivre_commande"],
        },
      ],
    },
    // Le repli côté serveur (bêta) : si Claude Opus 5.5 refuse, l’API refait
    // la requête sur le modèle qu’Anthropic recommande pour ce type de refus,
    // quand il y en a un. Seul un refus le déclenche, pas une surcharge.
    // Les autres bêtas : le nettoyage du contexte, la compaction, et le
    // connecteur MCP.
    betas: [
      "server-side-fallback-2026-07-01",
      "context-management-2025-06-27",
      BETA_COMPACTION,
      ...(connecteur ? [BETA_MCP] : []),
    ],
    fallbacks: "default",
  } satisfies Parameters<typeof boucleAgent>[0];
}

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
  // Le prompt système de la boutique, le même à chaque réponse
  const fiche = chargerBoutique(boutique);
  const systeme = construirePromptSysteme(fiche);

  // Les outils du back-office (src/outils-mcp.ts) : sans MCP_KALYO_SHOP_URL,
  // ceux d’Iris ; avec une adresse locale, ceux du serveur MCP, par le client du
  // SDK ; avec une adresse publique, le connecteur, et l’API appelle elle-même
  // le serveur : le runner n’exécute plus rien.
  const session = { boutique, client };
  // Le client, pour Anthropic : un pseudonyme opaque, jamais son nom
  const utilisateur = pseudonyme(boutique, client);
  // La boutique, pour Anthropic : son profil utilisateur, s’il existe
  const profil = profilDe(boutique);
  const connecteur = avecConnecteur() ? connecteurMcp(session, undefined, fiche.outils) : undefined;
  const mcpLocal = MCP_KALYO_SHOP_URL && !connecteur ? await outilsMcpLocaux(session, surOutil) : undefined;
  try {
    // Seuls les outils que la boutique liste (boutiques/<slug>.json, bloc outils)
    // L’appel programmatique passe par l’exécution de code : une boutique qui
    // ne la liste pas garde l’appel direct
    const programmatique = APPEL_PROGRAMMATIQUE && fiche.outils.includes("code_execution");
    const outils = connecteur ? [] : outilsPermis(fiche, mcpLocal?.outils ?? outilsIris(session, surOutil, programmatique));
    // web_fetch ne lit que l’adresse d’un résultat de suivre_commande, outil
    // exécuté par le code. Avec le connecteur, suivre_commande devient un outil
    // du serveur MCP, dont les résultats ne sont pas une source d’adresse : la
    // lecture de la page du transporteur s’en va.
    const outilsAnthropic = outilsPermis(fiche, connecteur ? [RECHERCHE_WEB, EXECUTION_CODE] : OUTILS_ANTHROPIC);

    // Une conversation trop longue est compactée par l’API avant l’envoi. La
    // requête qui compacte n’a pas le serveur MCP : le connecteur y manque.
    const preparation = await preparerMessages(
      {
        modele: MODELE,
        systeme,
        outils: [...outils, ...outilsAnthropic],
        historique: lireConversation(boutique, client),
        compaction: lireCompaction(boutique, client),
        utilisateur,
        profil,
      },
      question,
    );
    if (preparation.nouvelleCompaction) {
      enregistrerCompaction(boutique, client, preparation.nouvelleCompaction);
    }
    if (preparation.coutCompaction > 0) {
      enregistrerCout({ boutique, client, poste: "compaction", modele: MODELE, usages: [], cout: preparation.coutCompaction });
    }

    // Une question produit : les quelques fiches du catalogue qui y répondent
    // le mieux, trouvées sans appel à l’API, rejoignent la question
    // (avec le dernier échange : une relance ne nomme pas toujours le produit)
    const produits =
      suite.type === "reponse" && suite.catalogue ? chercherProduits(boutique, question, 5, dernierEchange(lireConversation(boutique, client))) : [];

    // Les documents de la boutique s’ajoutent ensuite, en tête, et la pièce
    // jointe avec la question : la limite de l’historique porte sur la
    // conversation, pas sur eux. Le bloc de compaction, s’il y en a un, passe
    // devant tout : l’API l’exige en premier. Les documents le suivent, et leur
    // cache devient propre à cette conversation.
    // La consigne de suite décidée par le tri ferme le dernier message
    const messages = avecCompaction(
      preparation.bloc,
      avecDocuments(
        blocsDocuments(boutique),
        avecConsigne(consigneDeSuite(suite), avecResultats(produits, avecPiece(piece, preparation.messages))),
      ),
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
        // Un outil du connecteur MCP aussi : mcp_tool_use, puis mcp_tool_result.
        // Le texte qui suit un résultat commence un nouveau paragraphe.
        if (bloc.type === "server_tool_use" || bloc.type === "mcp_tool_use") {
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
        requeteReponse({
          systeme,
          messages,
          utilisateur,
          profil,
          connecteur,
          outilsAnthropic,
          previousMessageId: reponsePrecedente(boutique, client),
        }),
        // La session : la boutique et le client, pour les outils
        session,
        // Les outils à exécuter, leurs appels, et le signal qui permet
        // d’interrompre la requête
        { ecouter, surOutil, signal, outils },
      );
      // Un refus (stop_reason « refusal ») : le texte déjà reçu est à jeter, et
      // l’échange n’entre pas dans l’historique, pour que le tour suivant reparte
      // sans lui
      // Une réponse coupée par max_tokens entre dans l’historique, marquée comme
      // une réponse interrompue
      // Tous les tours de la réponse entrent au journal des coûts, refus compris :
      // un refus peut être facturé, on le compte par prudence
      enregistrerCout({ boutique, client, poste: "reponse", modele: MODELE, usages: tours.map((tour) => tour.usage) });
      enregistrerDiagnostic(boutique, client, tours);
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
  } finally {
    // La connexion au serveur MCP ne sert qu’à cette réponse
    await mcpLocal?.fermer();
  }
}
