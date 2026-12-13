import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { lireConversation } from "./conversations.ts";
import { calculerCout } from "./cout.ts";
import { type Piece, TAILLE_MAX_PIECE, TYPES_PIECES } from "./pieces.ts";
import { chargerBoutique, listerBoutiques } from "./prompt.ts";
import { MESSAGE_REFUS, MODELE, repondreEnDirect } from "./repondre.ts";
import { decrireAppel } from "./outils-iris.ts";
import { BORNE_DU_SERVEUR, limiteursParBoutique } from "./plafonds.ts";
import { detailDePanne, estPassagere, messageDePanne } from "./pannes.ts";
import { lireStatut } from "./escalade.ts";
import { secretPseudonymes } from "./pseudonyme.ts";
import { comprendre, decrireSuite } from "./router.ts";
import { classerPanne, fileDesReponses, FileSaturee } from "./file-attente.ts";
import { reponseDeSecours } from "./secours.ts";
import type { Tri } from "./tri.ts";

// Le serveur du chat : la page de démonstration d’une boutique avec son widget,
// et les deux routes que le widget appelle.
//   npm run serveur, puis http://localhost:3000 (et npm run kalyo-shop, que les
//   outils d’Iris appellent)
const PORT = 3000;
// Chaque message part chez Anthropic avec le pseudonyme du client
// (src/pseudonyme.ts) : sans secret, le serveur ne démarre pas
secretPseudonymes();
// Une pièce jointe voyage en base64 dans le corps de la requête : on relève la
// limite de Fastify (1 Mo par défaut) au-dessus de la taille maximale d’un fichier
const app = Fastify({ logger: true, bodyLimit: 2 * TAILLE_MAX_PIECE });

// La page de démonstration et les fichiers du widget, servis tels quels
await app.register(fastifyStatic, { root: resolve("widget") });

// Une conversation par boutique et par client : les deux figurent dans l’URL.
// Fastify vérifie ces paramètres avant d’appeler la route.
interface Conversation {
  Params: { boutique: string; client: string };
}
const parametres = {
  type: "object",
  properties: {
    boutique: { type: "string", enum: listerBoutiques() },
    client: { type: "string", pattern: "^[A-Za-z0-9-]{1,64}$" },
  },
  required: ["boutique", "client"],
};

// Les plafonds de chaque boutique (boutiques/<slug>.json, bloc plafonds) :
// tant de messages par minute pour un même client, et une longueur de
// message. Le client vient ici du navigateur ; un vrai site le tirerait de
// sa session.
const limiter = limiteursParBoutique((boutique) => chargerBoutique(boutique).plafonds.messagesParMinute);
// La file d’attente des réponses (src/file-attente.ts)
const file = fileDesReponses;

// La conversation enregistrée, que le widget réaffiche à l’ouverture
app.get<Conversation>(
  "/api/boutiques/:boutique/conversations/:client",
  { schema: { params: parametres } },
  async (requete) => lireConversation(requete.params.boutique, requete.params.client),
);

// Le statut d’une réclamation ouverte par le chat, pour le client qui l’a
// ouverte : une phrase, rien de l’enquête de l’agent
app.get<{ Params: Conversation["Params"] & { reclamation: string } }>(
  "/api/boutiques/:boutique/conversations/:client/reclamations/:reclamation",
  {
    schema: {
      params: {
        ...parametres,
        properties: { ...parametres.properties, reclamation: { type: "string", pattern: "^KS-[0-9]{6}(-[0-9]+)?$" } },
        required: [...parametres.required, "reclamation"],
      },
    },
  },
  async (requete, reponse) => {
    const { boutique, client, reclamation } = requete.params;
    const statut = await lireStatut(boutique, client, reclamation).catch(() => undefined);
    return statut ?? reponse.code(404).send({ message: "Réclamation introuvable" });
  },
);

// Un nouveau message : la réponse part au navigateur en Server-Sent Events
app.post<Conversation & { Body: { message: string; piece?: Piece } }>(
  "/api/boutiques/:boutique/conversations/:client/messages",
  {
    schema: {
      params: parametres,
      body: {
        type: "object",
        properties: {
          message: { type: "string", minLength: 1, maxLength: BORNE_DU_SERVEUR },
          // Une photo ou un PDF joint au message, encodé en base64
          piece: {
            type: "object",
            properties: {
              nom: { type: "string", minLength: 1, maxLength: 200 },
              type: { type: "string", enum: TYPES_PIECES },
              donnees: { type: "string", maxLength: Math.ceil((TAILLE_MAX_PIECE * 4) / 3) },
            },
            required: ["nom", "type", "donnees"],
            additionalProperties: false,
          },
        },
        required: ["message"],
      },
    },
  },
  async (requete, reponse) => {
    const { boutique, client } = requete.params;
    const { message: question, piece } = requete.body;

    // Un message trop long pour cette boutique : 413, avant tout appel à l’API
    const { longueurMessage } = chargerBoutique(boutique).plafonds;
    if (question.length > longueurMessage) {
      return reponse.code(413).send({ message: `Votre message dépasse ${longueurMessage} caractères. Raccourcissez-le, ou envoyez-le en plusieurs fois.` });
    }

    // Trop de messages : 429, avant tout appel à l’API
    const rythme = limiter(boutique, client);
    if (!rythme.accepte) {
      requete.log.warn({ boutique, client, reessayerDans: rythme.reessayerDans }, "Trop de messages");
      return reponse
        .code(429)
        .header("retry-after", rythme.reessayerDans)
        .send({ message: `Vous envoyez beaucoup de messages. Réessayez dans ${rythme.reessayerDans} s.` });
    }

    // On écrit soi-même la réponse HTTP, qui reste ouverte le temps du flux
    reponse.hijack();
    reponse.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    // Un événement SSE : son nom, ses données sur une ligne, puis une ligne vide
    const envoyer = (evenement: string, donnees: object) =>
      reponse.raw.write(`event: ${evenement}\ndata: ${JSON.stringify(donnees)}\n\n`);

    // Le navigateur ferme la connexion (bouton Arrêter, page quittée) avant la
    // fin : on arrête aussitôt le flux vers l’API, qui cesse de générer
    const interruption = new AbortController();
    reponse.raw.on("close", () => {
      if (!reponse.raw.writableFinished) interruption.abort();
    });

    let triObtenu: Tri | undefined;
    const demande = { boutique, client, question, piece };
    try {
      // La file d’attente devant l’API (src/file-attente.ts) : le client
      // apprend sa place tant qu’il attend
      await file.executer(async () => {
        // Avant de répondre, Iris comprend la demande et décide de la suite :
        // le widget l’apprend avant le premier mot
        const compris = await comprendre(demande);
        triObtenu = compris.tri;
        const { tri, suite, duree } = compris;
        requete.log.info(
          { boutique, client, tri, piece: piece && { nom: piece.nom, type: piece.type }, dureeTri: Math.round(duree) },
          `Demande triée, suite : ${decrireSuite(suite)}`,
        );
        // Une réclamation ouverte : le widget affiche son numéro et son statut
        envoyer("suite", { type: suite.type, ...(suite.type === "reclamation" && { reclamation: suite.dossier }) });

        // Le texte au fil de l’eau, et les sources de chaque passage cité
        const { message, tours, preparation } = await repondreEnDirect(demande, suite, {
          surTexte: (texte) => envoyer("texte", { texte }),
          surSources: (sources) => envoyer("sources", { sources }),
          // Le début et la fin de chaque appel d’outil, avec ce que le widget affiche
          surOutil: ({ etat, appel }) => envoyer("outil", { etat, id: appel.id, libelle: decrireAppel(appel) }),
          signal: interruption.signal,
        });
        if (message.stop_reason === "refusal") {
          // Le client a peut-être lu un début de réponse : le widget le remplace
          envoyer("refus", { message: MESSAGE_REFUS });
          // La catégorie seule : stop_details porte un fallback_credit_token, un crédit de l’organisation
          requete.log.warn({ boutique, client, refus: message.stop_details?.category }, "Réponse refusée");
        } else {
          // max_tokens : la réponse a été coupée, le widget le signale
          if (message.stop_reason === "max_tokens") requete.log.warn({ boutique, client }, "Réponse coupée par max_tokens");
          envoyer("fin", { stop_reason: message.stop_reason });
        }
        // Les jetons de chaque tour de la boucle, cache compris, les outils
        // appelés, et ce que la réponse a coûté
        requete.log.info(
          {
            boutique,
            client,
            jetons: tours.map(({ usage }) => ({
              input_tokens: usage.input_tokens,
              cache_creation_input_tokens: usage.cache_creation_input_tokens,
              cache_read_input_tokens: usage.cache_read_input_tokens,
              output_tokens: usage.output_tokens,
            })),
            // Les outils d’Iris (tool_use), ceux d’Anthropic (server_tool_use) et
            // ceux du serveur MCP, appelés par le connecteur (mcp_tool_use)
            outils: tours.flatMap((tour) =>
              tour.content
                .filter((bloc) => bloc.type === "tool_use" || bloc.type === "server_tool_use" || bloc.type === "mcp_tool_use")
                .map((appel) => appel.name),
            ),
            // Le modèle qui a répondu : un autre que celui d’Iris après un repli
            modeles: [...new Set(tours.map((tour) => tour.model))],
            cout: Number(tours.reduce((cout, tour) => cout + calculerCout(MODELE, tour.usage), 0).toFixed(6)),
          },
          "Réponse envoyée",
        );
        if (preparation.nouvelleCompaction) {
          requete.log.info(
            {
              boutique,
              client,
              messagesCompactes: preparation.nouvelleCompaction.messages,
              jetons: preparation.jetons,
              cout: Number(preparation.coutCompaction.toFixed(6)),
            },
            "Conversation longue : anciens messages compactés par l’API",
          );
        }
      }, (position) => envoyer("attente", { position }));
    } catch (erreur) {
      // Trop de monde, une limite de débit ou un plafond de dépenses : une
      // réponse de secours, et un conseiller reçoit la demande
      const panne = erreur instanceof FileSaturee ? "file-pleine" : classerPanne(erreur);
      if (panne !== "surcharge" && panne !== "autre") {
        requete.log.warn({ boutique, client, panne, limite: file.limite, enAttente: file.enAttente }, "Réponse de secours");
        // Le message de secours remplace ce que le client a pu lire d’une réponse
        // interrompue par la limite
        envoyer("secours", { message: await reponseDeSecours(demande, panne, triObtenu) });
        reponse.raw.end();
        return;
      }
      if (erreur instanceof Anthropic.APIUserAbortError) {
        requete.log.info({ boutique, client }, "Réponse interrompue par le client, flux vers l’API arrêté");
      } else if (erreur instanceof Anthropic.APIError) {
        // L’API n’a pas pu répondre, même après les nouvelles tentatives du SDK.
        // Une panne passagère est un avertissement ; le reste, une erreur à corriger.
        requete.log[estPassagere(erreur) ? "warn" : "error"](
          { boutique, client, ...detailDePanne(erreur) },
          "L’API n’a pas pu répondre",
        );
        envoyer("erreur", { message: messageDePanne(erreur) });
      } else {
        requete.log.error(erreur);
        envoyer("erreur", { message: messageDePanne(erreur) });
      }
    }
    reponse.raw.end();
  },
);

// Lancé par npm run serveur, il écoute ; importé par un test, il attend
// qu’on le démarre sur le port de son choix. L’adresse d’écoute : celle par
// défaut de Fastify sur un poste ; 0.0.0.0 dans un conteneur, pour que Caddy
// le joigne (HOTE dans deploiement/compose.yaml)
export { app };
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await app.listen({ port: PORT, host: process.env.HOTE });
