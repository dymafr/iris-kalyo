import type Anthropic from "@anthropic-ai/sdk";
import { creerClient } from "./client.ts";
import { enregistrerTransmission } from "./conversations.ts";
import { enregistrerCout } from "./couts.ts";
import type { Panne } from "./file-attente.ts";
import { chargerBoutique } from "./prompt.ts";
import { avecProfil } from "./profils.ts";
import { pseudonyme } from "./pseudonyme.ts";
import type { Demande } from "./repondre.ts";
import type { Tri } from "./tri.ts";

// La réponse de secours, quand Iris ne peut pas répondre à temps : la file est
// pleine, ou l’API répond 429 même après les nouvelles tentatives du SDK. Le
// client n’attend pas dans le vide : un conseiller de la boutique reçoit sa
// demande (la transmission que lit le back-office), et Claude Haiku 5.5, qui a
// ses propres limites de débit, l’en avertit en deux phrases, sans outil. À un
// plafond de dépenses, plus rien ne passe : un texte fixe, sans appel à l’API.

export const MODELE_SECOURS = "claude-haiku-5-5";
const anthropic = creerClient({ timeout: 15_000, maxRetries: 1 });

export const MESSAGE_FIXE =
  "Notre service est très demandé en ce moment. Votre message a bien été transmis à un conseiller de la boutique, qui vous répond dès que possible ici même.";

export async function reponseDeSecours(demande: Demande, panne: Panne | "file-pleine", tri?: Tri): Promise<string> {
  const { boutique, client, question } = demande;
  // La demande part au conseiller, avec le tri s’il a eu lieu, sinon le message tel quel
  enregistrerTransmission(boutique, client, tri ?? { intention: "autre", numeroCommande: null, urgence: "normale", clarification: null, resume: question });
  if (panne === "plafond-depenses" || panne === "autre") return MESSAGE_FIXE;
  try {
    const message = await anthropic.messages.create({
      model: MODELE_SECOURS,
      max_tokens: 300,
      system: `Tu es Iris, l’assistante du service client de ${chargerBoutique(boutique).nom}. Le service est très demandé : tu ne peux ni consulter les commandes ni répondre sur le fond. En deux phrases, en vouvoyant, accuse réception du message du client et dis-lui qu’un conseiller de la boutique a reçu sa demande et lui répond ici dès que possible. Ne promets ni délai, ni geste, ni décision.`,
      messages: [{ role: "user", content: question }],
      metadata: { user_id: pseudonyme(boutique, client) },
      output_config: { effort: "low" },
      ...avecProfil(boutique),
    });
    enregistrerCout({ boutique, client, poste: "reponse", modele: MODELE_SECOURS, usages: [message.usage] });
    const texte = message.content
      .filter((bloc): bloc is Anthropic.TextBlock => bloc.type === "text")
      .map((bloc) => bloc.text)
      .join("");
    return message.stop_reason === "end_turn" && texte ? texte : MESSAGE_FIXE;
  } catch {
    return MESSAGE_FIXE;
  }
}
