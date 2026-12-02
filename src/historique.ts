import Anthropic from "@anthropic-ai/sdk";
import type { MessageTexte, Resume } from "./conversations.ts";
import { calculerCout } from "./cout.ts";

// Au-delà de ce nombre de jetons en entrée, les anciens échanges sont résumés.
// Volontairement bas pour la démonstration : en production, plutôt 20 000 ou plus.
export const LIMITE_JETONS = 2300;
// Les derniers messages restent toujours entiers : les deux derniers échanges
const MESSAGES_GARDES = 4;
// Résumer est une tâche simple : un modèle bien moins cher suffit
export const MODELE_RESUME = "claude-haiku-5-5";

const anthropic = new Anthropic();

// Ce que l’on sait de la conversation avant d’envoyer une nouvelle question
export interface Contexte {
  modele: string; // le modèle qui recevra la requête : les jetons se comptent pour lui
  systeme: string;
  historique: MessageTexte[]; // tous les messages enregistrés
  resume?: Resume; // le résumé déjà fait, s’il y en a un
}

export interface Preparation {
  messages: Anthropic.MessageParam[]; // ce qu’on envoie à l’API
  jetons: number; // les jetons en entrée de cette requête, comptés avant l’envoi
  nouveauResume?: Resume; // à enregistrer, si les anciens messages viennent d’être résumés
  coutResume: number; // ce qu’a coûté ce résumé, en dollars
}

// Le résumé passe en tête du premier message gardé, qui est toujours celui du
// client : la conversation commence ainsi par user, et les rôles alternent
function avecResume(resume: Resume | undefined, messages: MessageTexte[]): Anthropic.MessageParam[] {
  const [premier, ...suite] = messages;
  if (!resume || !premier) return messages;
  const encadre = `<resume_conversation>\nRésumé des échanges précédents avec ce client :\n${resume.texte}\n</resume_conversation>`;
  return [
    {
      role: "user",
      content: [
        { type: "text", text: encadre },
        { type: "text", text: premier.content },
      ],
    },
    ...suite,
  ];
}

// Résume des messages, en reprenant le résumé précédent s’il existe
async function resumer(precedent: string | undefined, messages: MessageTexte[]) {
  const transcription = messages
    .map((message) => `${message.role === "user" ? "Client" : "Iris"} : ${message.content}`)
    .join("\n");
  const reponse = await anthropic.messages.create({
    model: MODELE_RESUME,
    max_tokens: 4000,
    system:
      "Tu résumes une conversation entre un client et Iris, l’assistante du service client d’une boutique en ligne. " +
      "Ton résumé remplacera ces messages dans la suite de la conversation : garde tout ce qui peut encore servir " +
      "(prénom, numéros de commande, produits, adresses, dates, problèmes signalés, ce qu’Iris a répondu ou annoncé, " +
      "ce qui reste en suspens). Écris en français, en texte brut, en 120 mots au plus.",
    messages: [
      {
        role: "user",
        content: `${precedent ? `<resume_precedent>\n${precedent}\n</resume_precedent>\n` : ""}<messages>\n${transcription}\n</messages>`,
      },
    ],
    output_config: { effort: "low" },
  });
  const texte = reponse.content
    .filter((bloc) => bloc.type === "text")
    .map((bloc) => bloc.text)
    .join("");
  return { texte, cout: calculerCout(MODELE_RESUME, reponse.usage) };
}

// Prépare les messages d’une nouvelle question : la conversation telle quelle si
// elle tient sous la limite, sinon les plus anciens messages rejoignent le résumé
// et seuls les derniers restent entiers.
export async function preparerMessages(
  { modele, systeme, historique, resume }: Contexte,
  question: string,
): Promise<Preparation> {
  const compter = async (messages: Anthropic.MessageParam[]) =>
    (await anthropic.messages.countTokens({ model: modele, system: systeme, messages })).input_tokens;

  // Les messages que le résumé ne couvre pas encore, puis la question
  const recents = historique.slice(resume?.messages ?? 0);
  const nouveau: MessageTexte = { role: "user", content: question };
  const messages = avecResume(resume, [...recents, nouveau]);
  const jetons = await compter(messages);
  if (jetons <= LIMITE_JETONS || recents.length <= MESSAGES_GARDES) {
    return { messages, jetons, coutResume: 0 };
  }

  // Trop long : tout ce qui précède les derniers messages part dans le résumé
  const anciens = recents.slice(0, -MESSAGES_GARDES);
  const { texte, cout } = await resumer(resume?.texte, anciens);
  const nouveauResume = { texte, messages: (resume?.messages ?? 0) + anciens.length };
  const messagesLimites = avecResume(nouveauResume, [...recents.slice(-MESSAGES_GARDES), nouveau]);
  return {
    messages: messagesLimites,
    jetons: await compter(messagesLimites),
    nouveauResume,
    coutResume: cout,
  };
}
