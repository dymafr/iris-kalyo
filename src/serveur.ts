import { resolve } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { lireConversation } from "./conversations.ts";
import { listerBoutiques } from "./prompt.ts";
import { repondreEnDirect } from "./repondre.ts";
import { comprendre, decrireSuite } from "./router.ts";

// Le serveur du chat : la page de démonstration d’une boutique avec son widget,
// et les deux routes que le widget appelle.
//   npm run serveur, puis http://localhost:3000
const PORT = 3000;
const app = Fastify({ logger: true });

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

// La conversation enregistrée, que le widget réaffiche à l’ouverture
app.get<Conversation>(
  "/api/boutiques/:boutique/conversations/:client",
  { schema: { params: parametres } },
  async (requete) => lireConversation(requete.params.boutique, requete.params.client),
);

// Un nouveau message : la réponse part au navigateur en Server-Sent Events
app.post<Conversation & { Body: { message: string } }>(
  "/api/boutiques/:boutique/conversations/:client/messages",
  {
    schema: {
      params: parametres,
      body: {
        type: "object",
        properties: { message: { type: "string", minLength: 1, maxLength: 2000 } },
        required: ["message"],
      },
    },
  },
  async (requete, reponse) => {
    const { boutique, client } = requete.params;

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

    try {
      const demande = { boutique, client, question: requete.body.message };
      // Avant de répondre, Iris comprend la demande et décide de la suite :
      // le widget l’apprend avant le premier mot
      const { tri, suite, duree } = await comprendre(demande);
      requete.log.info(
        { boutique, client, tri, dureeTri: Math.round(duree) },
        `Demande triée, suite : ${decrireSuite(suite)}`,
      );
      envoyer("suite", { type: suite.type });

      const { message, preparation } = await repondreEnDirect(
        demande,
        suite,
        (texte) => envoyer("texte", { texte }),
        interruption.signal,
      );
      envoyer("fin", { stop_reason: message.stop_reason });
      if (preparation.nouveauResume) {
        requete.log.info(
          { boutique, client, messagesResumes: preparation.nouveauResume.messages, jetons: preparation.jetons },
          "Conversation longue : anciens messages résumés",
        );
      }
    } catch (erreur) {
      if (erreur instanceof Anthropic.APIUserAbortError) {
        requete.log.info({ boutique, client }, "Réponse interrompue par le client, flux vers l’API arrêté");
      } else {
        requete.log.error(erreur);
        envoyer("erreur", { message: "Iris est indisponible pour le moment. Réessayez dans un instant." });
      }
    }
    reponse.raw.end();
  },
);

await app.listen({ port: PORT });
