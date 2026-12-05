import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { backOffice, type Session } from "../src/back-office.ts";
import { DESCRIPTION_NUMERO, DESCRIPTIONS, expliquer, marquerSaisies } from "../src/outils-iris.ts";

// Les outils du serveur MCP du back-office : ceux d’Iris, sortis de son code
// pour que toute application de Kalyo (le chat d’Iris, un outil interne, une
// autre application) les appelle de la même façon. Ils lisent le
// back-office de Kalyo Shop, en lecture seule, pour la session du jeton. Mêmes
// descriptions, mêmes erreurs et même marquage du texte saisi par le client que
// les outils d’Iris (src/outils-iris.ts).

// L’entrée des outils qui portent sur une commande : son numéro, et rien
// d’autre (strictObject : une propriété de plus est refusée)
const parNumero = z.strictObject({
  numero_commande: z.string().regex(/^KS-[0-9]{6}$/).describe(DESCRIPTION_NUMERO),
});

// Ce que les outils annoncent au client MCP : ils lisent, ne changent rien, et
// ne sortent pas du back-office. Des indications, que le client peut afficher
// ou suivre : le serveur n’en tire aucune garantie.
const LECTURE = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

// Un serveur MCP pour une session : le serveur HTTP en construit un par
// requête, à partir du jeton. Claude ne donne que le numéro de commande.
export function creerServeurMcp(session: Session): McpServer {
  const serveur = new McpServer({ name: "kalyo-shop", version: "1.0.0" });

  serveur.registerTool(
    "lister_commandes",
    { title: "Lister les commandes", description: DESCRIPTIONS.lister_commandes, inputSchema: z.strictObject({}), annotations: LECTURE },
    () => resultat(() => backOffice.commandes(session)),
  );
  serveur.registerTool(
    "lire_commande",
    { title: "Lire une commande", description: DESCRIPTIONS.lire_commande, inputSchema: parNumero, annotations: LECTURE },
    ({ numero_commande }) => resultat(async () => marquerSaisies(await backOffice.commande(session, numero_commande))),
  );
  serveur.registerTool(
    "suivre_commande",
    { title: "Suivre une commande", description: DESCRIPTIONS.suivre_commande, inputSchema: parNumero, annotations: LECTURE },
    ({ numero_commande }) => resultat(() => backOffice.suivi(session, numero_commande)),
  );
  serveur.registerTool(
    "verifier_retour",
    { title: "Vérifier un retour", description: DESCRIPTIONS.verifier_retour, inputSchema: parNumero, annotations: LECTURE },
    ({ numero_commande }) => resultat(() => backOffice.retour(session, numero_commande)),
  );
  return serveur;
}

// Le résultat d’un outil : le JSON du back-office, indenté, dans un bloc de
// texte. Un échec reste un résultat, marqué isError et réduit à son code : le
// client MCP le renvoie à Claude, qui décide de la suite.
async function resultat(lire: () => Promise<unknown>) {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await lire(), null, 2) }] };
  } catch (erreur) {
    return { content: [{ type: "text" as const, text: expliquer(erreur) }], isError: true };
  }
}
