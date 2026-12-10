import type Anthropic from "@anthropic-ai/sdk";
import type { FastifyInstance } from "fastify";
import { type OptionsWebhooks, traiterEvenement } from "../src/webhooks.ts";
import type { Registre } from "./registre.ts";

// La route qui reçoit les webhooks d’Anthropic : POST /webhooks/anthropic.
// La signature se calcule sur les octets reçus : le corps se lit brut, dans
// ce plugin seulement, sans toucher aux routes JSON du reste du serveur.
export interface OptionsRoute extends OptionsWebhooks {
  anthropic: Anthropic;
  registre: Registre;
  journal?: (ligne: string) => void;
}

export async function routeWebhooks(app: FastifyInstance, options: OptionsRoute) {
  const { anthropic, registre, journal = console.log } = options;
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_requete, corps, fait) => fait(null, corps));

  app.post("/webhooks/anthropic", async (requete, reponse) => {
    let evenement;
    try {
      // unwrap() vérifie la signature avec ANTHROPIC_WEBHOOK_SIGNING_KEY, et
      // refuse une charge vieille de plus de 5 minutes
      evenement = anthropic.beta.webhooks.unwrap(String(requete.body), { headers: requete.headers as Record<string, string> });
    } catch {
      journal("webhook refusé : signature invalide ou trop ancienne");
      return reponse.code(400).send({ erreur: "signature invalide" });
    }
    // Une nouvelle livraison du même événement garde son ID : elle s’accepte,
    // et ne se traite pas deux fois
    if (!registre.noterWebhook(evenement.id, evenement.data.type)) {
      journal(`${evenement.data.type} ${evenement.data.id} : déjà reçu (${evenement.id})`);
      return reponse.code(200).send({ recu: true });
    }
    // 200 tout de suite, le traitement ensuite : l’API n’attend pas la fin.
    // Jamais de redirection, qui désactiverait le point d’arrivée
    traiterEvenement(anthropic, evenement, options).then(journal, (erreur: Error) =>
      journal(`${evenement.data.type} ${evenement.data.id} : échec du traitement, ${erreur.message}`),
    );
    return reponse.code(200).send({ recu: true });
  });
}
