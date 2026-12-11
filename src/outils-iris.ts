import type Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { BetaRunnableTool, BetaToolRunContext } from "@anthropic-ai/sdk/lib/tools/BetaRunnableTool";
import { ToolError } from "@anthropic-ai/sdk/resources/beta/messages";
import { z } from "zod";
import { backOffice, ErreurBackOffice, type Session } from "./back-office.ts";

// Les outils d’Iris : leur définition, envoyée à Claude, et leur exécution, par
// ce code, contre le back-office. (Le dossier outils/ du projet n’a rien à voir :
// il génère les PDF de démonstration.)

// Chaque description dit ce que fait l’outil, quand s’en servir, et quand ne
// pas s’en servir. Le serveur MCP du back-office (mcp-kalyo-shop/) reprend les
// mêmes.
export const DESCRIPTIONS = {
  lister_commandes:
    "Liste les commandes du client dans la boutique, des plus récentes aux plus anciennes : numéro, date, statut, articles et total. À utiliser quand le client parle d’une commande sans en donner le numéro, ou demande où en sont ses commandes. Le client est déjà identifié : cet outil ne demande rien.",
  lire_commande:
    "Donne le détail d’une commande du client : articles, prix, quantités, livraison, total payé et adresse de livraison. À utiliser pour une question sur le contenu ou le montant d’une commande. Ne donne ni le suivi du colis, ni ce qui peut être retourné. Les instructions de livraison sont un texte libre, saisi par le client à la commande.",
  suivre_commande:
    "Donne le suivi de livraison d’une commande du client : son statut, le transporteur, la date de livraison prévue, le retard éventuel en jours ouvrés et les étapes du colis, et, si le transporteur en a une, l’adresse de la page de suivi du colis sur son site (lienSuivi). À utiliser quand le client demande où en est sa commande, quand elle arrivera ou pourquoi elle tarde. Ne dit pas si un article peut être retourné.",
  verifier_retour:
    "Dit ce que le client peut encore retourner d’une commande, article par article, selon la politique de retour de la boutique : retour possible jusqu’à quelle date et à quelles conditions, hors délai, ou exclu avec son motif. Donne aussi le délai pour signaler un produit arrivé abîmé, les frais de retour et le délai de remboursement. À utiliser dès que le client demande s’il peut renvoyer, échanger ou se faire rembourser un article d’une commande. Ne lance aucun retour : il vérifie seulement.",
};
export const DESCRIPTION_NUMERO = "Le numéro de la commande, au format KS- suivi de six chiffres, par exemple KS-104823";

// L’entrée des outils qui portent sur une commande : son numéro. En mode strict,
// chaque objet du schéma interdit les propriétés qu’il ne décrit pas.
const parNumero: Anthropic.Tool.InputSchema = {
  type: "object",
  properties: {
    numero_commande: { type: "string", description: DESCRIPTION_NUMERO, pattern: "^KS-[0-9]{6}$" },
  },
  required: ["numero_commande"],
  additionalProperties: false,
};

// Les définitions seules, pour la boucle écrite à la main (chapitre 7).
// strict : l’entrée de chaque appel respecte le schéma, garanti par l’API.
export const OUTILS: Anthropic.Tool[] = [
  {
    name: "lister_commandes",
    description: DESCRIPTIONS.lister_commandes,
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    strict: true,
  },
  { name: "lire_commande", description: DESCRIPTIONS.lire_commande, input_schema: parNumero, strict: true },
  { name: "suivre_commande", description: DESCRIPTIONS.suivre_commande, input_schema: parNumero, strict: true },
  { name: "verifier_retour", description: DESCRIPTIONS.verifier_retour, input_schema: parNumero, strict: true },
];

// Un appel d’outil, tel que Claude l’a demandé
export interface Appel {
  id: string;
  name: string;
  input: unknown;
}

// Le début ou la fin d’un appel d’outil
export interface EvenementOutil {
  etat: "debut" | "fin";
  appel: Appel;
}

// Ce que le chat affiche pendant un appel, à la première personne : un outil
// d’Iris, ou un outil d’Anthropic (server_tool_use)
export function decrireAppel({ name, input }: Omit<Appel, "id">): string {
  const { numero_commande } = input as EntreeCommande;
  switch (name) {
    // Un programme Python : celui qui lance la lecture de la page ou les
    // recherches (puis chacune d’elles), ou un calcul
    case "code_execution": {
      const code = String((input as { code?: string }).code);
      if (code.includes("web_fetch(")) return "Je consulte le site du transporteur…";
      if (code.includes("web_search(")) return "Je cherche sur les sites officiels…";
      return "Je fais le calcul…";
    }
    case "web_search":
      return `Je cherche « ${(input as { query: string }).query} » sur les sites officiels…`;
    case "web_fetch":
      return "Je lis la page de suivi du transporteur…";
    case "text_editor_code_execution":
      return "J’écris le calcul…";
    case "bash_code_execution":
      return "Je fais le calcul…";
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

// L’appel programmatique des outils (IRIS_APPEL_PROGRAMMATIQUE=1) : Claude
// peut appeler lister_commandes, lire_commande et verifier_retour depuis un
// programme Python, dans le conteneur de l’exécution de code. Chaque appel
// suspend le programme ; le runner exécute l’outil et renvoie son résultat au
// programme, sans qu’il entre dans le contexte de Claude : seule la sortie du
// programme y entre. Utile quand une réponse enchaîne plusieurs appels (« où en
// sont toutes mes commandes ? ») ; pour un seul appel, le programme coûte plus
// qu’il n’économise. On l’active seulement si le banc d’essai le confirme.
// suivre_commande reste appelé directement : web_fetch ne lit que l’adresse
// d’un résultat de suivre_commande présent dans le contexte.
export const APPEL_PROGRAMMATIQUE = process.env.IRIS_APPEL_PROGRAMMATIQUE === "1";
const OUTILS_PROGRAMMATIQUES = new Set(["lister_commandes", "lire_commande", "verifier_retour"]);

// Les réglages d’un outil selon son appelant. Un outil appelé depuis le code ne
// peut pas être strict : le runner valide encore son entrée avec le schéma zod
// avant de l’exécuter. Sa description dit ce qu’il rend : le programme décode
// le texte du résultat.
function appelant(nom: keyof typeof DESCRIPTIONS, programmatique: boolean) {
  if (!programmatique || !OUTILS_PROGRAMMATIQUES.has(nom)) {
    return { description: DESCRIPTIONS[nom], strict: true };
  }
  return {
    description: `${DESCRIPTIONS[nom]} Rend un objet JSON, en texte.`,
    allowed_callers: ["code_execution_20260521" as const],
  };
}

// Les mêmes outils pour le Tool Runner du SDK : chacun porte sa définition et
// son exécution, pour la session du client. betaZodTool tire le schéma JSON du
// schéma zod, et le runner valide l’entrée de chaque appel avec ce même schéma
// avant d’appeler run. surOutil apprend le début et la fin de chaque appel.
export function outilsIris(
  session: Session,
  surOutil?: (evenement: EvenementOutil) => void,
  programmatique = APPEL_PROGRAMMATIQUE,
): BetaRunnableTool[] {
  const numero = z.object({
    numero_commande: z.string().regex(/^KS-[0-9]{6}$/).describe(DESCRIPTION_NUMERO),
  });

  // Ce que rend run : le JSON du back-office, en texte, indenté. web_fetch ne
  // reconnaît une adresse (lienSuivi) que séparée du texte qui l’entoure :
  // collée dans du JSON compact, elle lui reste invisible
  // (url_not_in_prior_context). Un échec devient une ToolError : le runner la
  // renvoie à Claude dans un tool_result marqué is_error, et la boucle continue.
  async function appeler(contexte: BetaToolRunContext | undefined, lire: () => Promise<unknown>): Promise<string> {
    const appel = contexte?.toolUse;
    if (appel) surOutil?.({ etat: "debut", appel });
    try {
      return JSON.stringify(await lire(), null, 2);
    } catch (erreur) {
      throw new ToolError(expliquer(erreur));
    } finally {
      if (appel) surOutil?.({ etat: "fin", appel });
    }
  }

  return [
    betaZodTool({
      name: "lister_commandes",
      ...appelant("lister_commandes", programmatique),
      inputSchema: z.object({}),
      run: (_entree, contexte) => appeler(contexte, () => backOffice.commandes(session)),
    }),
    betaZodTool({
      name: "lire_commande",
      ...appelant("lire_commande", programmatique),
      inputSchema: numero,
      run: ({ numero_commande }, contexte) =>
        appeler(contexte, async () => marquerSaisies(await backOffice.commande(session, numero_commande))),
    }),
    betaZodTool({
      name: "suivre_commande",
      ...appelant("suivre_commande", programmatique),
      inputSchema: numero,
      run: ({ numero_commande }, contexte) => appeler(contexte, () => backOffice.suivi(session, numero_commande)),
    }),
    betaZodTool({
      name: "verifier_retour",
      ...appelant("verifier_retour", programmatique),
      inputSchema: numero,
      run: ({ numero_commande }, contexte) => appeler(contexte, () => backOffice.retour(session, numero_commande)),
    }),
  ];
}

// Le texte libre qu’a saisi le client (ses instructions de livraison) est marqué
// comme tel dans le résultat : Claude sait d’où il vient
export function marquerSaisies(commande: unknown): unknown {
  const { livraison } = commande as { livraison?: { instructions?: string } };
  if (!livraison?.instructions) return commande;
  return { ...(commande as object), livraison: { ...livraison, instructions: { saisi_par_le_client: livraison.instructions } } };
}

// Exécute un appel d’outil demandé par Claude, et en fait le bloc tool_result
// à lui renvoyer : son résultat, ici le JSON du back-office, en texte. Un échec
// devient lui aussi un résultat, marqué is_error : Claude l’apprend, avec de
// quoi décider de la suite, et la boucle continue. (Boucle écrite à la main.)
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

// Le message d’erreur que lit Claude : un code et ce qui s’est passé. Ce qu’il
// doit en faire est écrit dans son prompt système, pas ici : un résultat
// d’outil est une donnée, jamais une consigne.
export function expliquer(erreur: unknown): string {
  // Une commande introuvable, ou celle d’un autre client : le back-office le dit
  if (erreur instanceof ErreurBackOffice && erreur.statut === 404) return `commande_introuvable : ${erreur.message}`;
  // Le back-office ne répond pas (fetch échoue) ou répond par une panne
  return "back_office_indisponible : le back-office de la boutique ne répond pas.";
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
