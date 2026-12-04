import type Anthropic from "@anthropic-ai/sdk";
import { backOffice, type Session } from "./back-office.ts";

// Les outils d’Iris : leur définition, envoyée à Claude, et leur exécution, par
// ce code, contre le back-office. (Le dossier outils/ du projet n’a rien à voir :
// il génère les PDF de démonstration.)

export const OUTILS: Anthropic.Tool[] = [
  {
    name: "suivre_commande",
    // Ce que fait l’outil, quand s’en servir, et quand ne pas s’en servir
    description:
      "Donne le suivi de livraison d’une commande du client : son statut, le transporteur, la date de livraison prévue, le retard éventuel en jours ouvrés et les étapes du colis. À utiliser quand le client demande où en est sa commande, quand elle arrivera ou pourquoi elle tarde, et qu’il a donné son numéro de commande. Ne dit pas si un article peut être retourné.",
    input_schema: {
      type: "object",
      properties: {
        numero_commande: {
          type: "string",
          description: "Le numéro de la commande, au format KS- suivi de six chiffres, par exemple KS-104823",
          pattern: "^KS-[0-9]{6}$",
        },
      },
      required: ["numero_commande"],
    },
  },
];

// L’entrée que décrit le schéma de l’outil
interface EntreeCommande {
  numero_commande: string;
}

// Exécute un appel d’outil demandé par Claude, et en fait le bloc tool_result
// à lui renvoyer : son résultat, ici le JSON du back-office, en texte
export async function executerOutil(
  appel: Anthropic.ToolUseBlock,
  session: Session,
): Promise<Anthropic.ToolResultBlockParam> {
  const resultat = await executer(appel, session);
  return { type: "tool_result", tool_use_id: appel.id, content: JSON.stringify(resultat) };
}

// Claude choisit l’outil et donne le numéro de commande ; la session donne la
// boutique et le client
function executer({ name, input }: Anthropic.ToolUseBlock, session: Session): Promise<unknown> {
  switch (name) {
    case "suivre_commande":
      return backOffice.suivi(session, (input as EntreeCommande).numero_commande);
    default:
      throw new Error(`Outil inconnu : ${name}`);
  }
}
