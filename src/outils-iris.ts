import type Anthropic from "@anthropic-ai/sdk";
import { backOffice, ErreurBackOffice, type Session } from "./back-office.ts";

// Les outils d’Iris : leur définition, envoyée à Claude, et leur exécution, par
// ce code, contre le back-office. (Le dossier outils/ du projet n’a rien à voir :
// il génère les PDF de démonstration.)

// L’entrée des outils qui portent sur une commande : son numéro. En mode strict,
// chaque objet du schéma interdit les propriétés qu’il ne décrit pas.
const parNumero: Anthropic.Tool.InputSchema = {
  type: "object",
  properties: {
    numero_commande: {
      type: "string",
      description: "Le numéro de la commande, au format KS- suivi de six chiffres, par exemple KS-104823",
      pattern: "^KS-[0-9]{6}$",
    },
  },
  required: ["numero_commande"],
  additionalProperties: false,
};

// Chaque description dit ce que fait l’outil, quand s’en servir, et quand ne
// pas s’en servir. strict : l’entrée de chaque appel respecte le schéma, garanti
// par l’API.
export const OUTILS: Anthropic.Tool[] = [
  {
    name: "lister_commandes",
    description:
      "Liste les commandes du client dans la boutique, des plus récentes aux plus anciennes : numéro, date, statut, articles et total. À utiliser quand le client parle d’une commande sans en donner le numéro, ou demande où en sont ses commandes. Le client est déjà identifié : cet outil ne demande rien.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: "lire_commande",
    description:
      "Donne le détail d’une commande du client : articles, prix, quantités, livraison, total payé et adresse de livraison. À utiliser pour une question sur le contenu ou le montant d’une commande. Ne donne ni le suivi du colis, ni ce qui peut être retourné.",
    input_schema: parNumero,
    strict: true,
  },
  {
    name: "suivre_commande",
    description:
      "Donne le suivi de livraison d’une commande du client : son statut, le transporteur, la date de livraison prévue, le retard éventuel en jours ouvrés et les étapes du colis. À utiliser quand le client demande où en est sa commande, quand elle arrivera ou pourquoi elle tarde. Ne dit pas si un article peut être retourné.",
    input_schema: parNumero,
    strict: true,
  },
  {
    name: "verifier_retour",
    description:
      "Dit ce que le client peut encore retourner d’une commande, article par article, selon la politique de retour de la boutique : retour possible jusqu’à quelle date et à quelles conditions, hors délai, ou exclu avec son motif. Donne aussi le délai pour signaler un produit arrivé abîmé, les frais de retour et le délai de remboursement. À utiliser dès que le client demande s’il peut renvoyer, échanger ou se faire rembourser un article d’une commande. Ne lance aucun retour : il vérifie seulement.",
    input_schema: parNumero,
    strict: true,
  },
];

// Ce que le chat affiche pendant un appel, à la première personne
export function decrireAppel({ name, input }: Anthropic.ToolUseBlock): string {
  const { numero_commande } = input as EntreeCommande;
  switch (name) {
    case "lister_commandes":
      return "Je retrouve les commandes du compte…";
    case "lire_commande":
      return `Je consulte la commande ${numero_commande}…`;
    case "suivre_commande":
      return `Je vérifie le suivi de la commande ${numero_commande}…`;
    case "verifier_retour":
      return `Je vérifie les conditions de retour de ${numero_commande}…`;
    default:
      return "Je consulte le back-office…";
  }
}

// L’entrée que décrit le schéma des outils qui portent sur une commande. En mode
// strict, l’API la garantit : rien à revalider.
interface EntreeCommande {
  numero_commande: string;
}

// Exécute un appel d’outil demandé par Claude, et en fait le bloc tool_result
// à lui renvoyer : son résultat, ici le JSON du back-office, en texte. Un échec
// devient lui aussi un résultat, marqué is_error : Claude l’apprend, avec de
// quoi décider de la suite, et la boucle continue.
export async function executerOutil(
  appel: Anthropic.ToolUseBlock,
  session: Session,
): Promise<Anthropic.ToolResultBlockParam> {
  try {
    const resultat = await executer(appel, session);
    return { type: "tool_result", tool_use_id: appel.id, content: JSON.stringify(resultat) };
  } catch (erreur) {
    return { type: "tool_result", tool_use_id: appel.id, is_error: true, content: expliquer(erreur) };
  }
}

// Le message d’erreur que lit Claude : ce qui s’est passé, et ce qu’il doit faire
function expliquer(erreur: unknown): string {
  // Une commande introuvable, ou celle d’un autre client : le back-office le dit
  if (erreur instanceof ErreurBackOffice && erreur.statut === 404) {
    return `${erreur.message} Vérifie le numéro avec le client, sans en essayer un autre de toi-même.`;
  }
  // Le back-office ne répond pas (fetch échoue) ou répond par une panne
  return "Le back-office de la boutique ne répond pas. Ne rappelle aucun outil : dis au client que tu ne peux pas consulter ses commandes pour le moment, et propose-lui qu’un conseiller reprenne sa demande.";
}

// Claude choisit l’outil et donne le numéro de commande ; la session donne la
// boutique et le client
function executer({ name, input }: Anthropic.ToolUseBlock, session: Session): Promise<unknown> {
  const { numero_commande } = input as EntreeCommande;
  switch (name) {
    case "lister_commandes":
      return backOffice.commandes(session);
    case "lire_commande":
      return backOffice.commande(session, numero_commande);
    case "suivre_commande":
      return backOffice.suivi(session, numero_commande);
    case "verifier_retour":
      return backOffice.retour(session, numero_commande);
    default:
      throw new Error(`Outil inconnu : ${name}`);
  }
}
