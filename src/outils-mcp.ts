import type Anthropic from "@anthropic-ai/sdk";
import { type MCPCallToolResultLike, mcpTools } from "@anthropic-ai/sdk/helpers/beta/mcp";
import type { BetaRunnableTool } from "@anthropic-ai/sdk/lib/tools/BetaRunnableTool";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { creerJeton } from "../mcp-kalyo-shop/jeton.ts";
import type { Session } from "./back-office.ts";
import type { EvenementOutil } from "./outils-iris.ts";

// Iris branchée sur le serveur MCP du back-office (npm run mcp-kalyo-shop), à
// l’adresse MCP_KALYO_SHOP_URL. Deux façons de le faire :
// - le connecteur MCP de l’API (adresse publique, en https) : l’API appelle
//   elle-même le serveur, pendant la requête, avec le jeton de la session ;
// - le client MCP du SDK (adresse locale ou privée) : le serveur d’Iris appelle
//   le serveur MCP, et le Tool Runner exécute ses outils comme ceux d’Iris.
// Sans MCP_KALYO_SHOP_URL, Iris garde ses propres outils (src/outils-iris.ts).
export const MCP_KALYO_SHOP_URL = process.env.MCP_KALYO_SHOP_URL;

// Le nom du serveur dans la requête, et ses quatre outils, les seuls permis
const NOM_SERVEUR = "kalyo-shop";
const OUTILS_PERMIS = ["lister_commandes", "lire_commande", "suivre_commande", "verifier_retour"];

// L’en-tête bêta du connecteur MCP
export const BETA_MCP = "mcp-client-2026-09-15";

// Le connecteur s’emploie avec une adresse publique : l’API ne joint qu’un
// serveur en https, accessible depuis internet
export const avecConnecteur = () => MCP_KALYO_SHOP_URL?.startsWith("https://") ?? false;

// D’où viennent les outils du back-office, en une ligne, pour le terminal
export function decrireBranchement(): string {
  if (!MCP_KALYO_SHOP_URL) return "les outils d’Iris (src/outils-iris.ts)";
  if (avecConnecteur()) return `le serveur MCP ${MCP_KALYO_SHOP_URL}, appelé par l’API (connecteur MCP)`;
  return `le serveur MCP ${MCP_KALYO_SHOP_URL}, appelé par ce code (client MCP du SDK)`;
}

// Le jeton de la session, signé par le secret partagé avec le serveur MCP
function jeton(session: Session): string {
  const secret = process.env.MCP_KALYO_SHOP_SECRET;
  if (!secret) throw new Error("MCP_KALYO_SHOP_SECRET absent du .env : aucun jeton pour le serveur MCP");
  return creerJeton(session, secret);
}

// Le connecteur : la définition du serveur (mcp_servers) et l’ensemble de ses
// outils (mcp_toolset, dans tools). Liste blanche : tous les outils du serveur
// sont coupés par défaut, seuls les quatre d’Iris sont permis ; un outil ajouté
// plus tard au serveur n’arrive pas dans le chat sans passer par ce code.
export function connecteurMcp(
  session: Session,
  adresse = MCP_KALYO_SHOP_URL!,
  // Les outils de la boutique (boutiques/<slug>.json, bloc outils) : un outil
  // que la boutique ne liste pas reste coupé
  permis: readonly string[] = OUTILS_PERMIS,
): {
  mcp_servers: Anthropic.Beta.BetaRequestMCPServerURLDefinition[];
  toolset: Anthropic.Beta.BetaMCPToolset;
} {
  return {
    mcp_servers: [
      {
        type: "url",
        url: adresse,
        name: NOM_SERVEUR,
        // Le jeton d’accès, que l’API envoie au serveur dans l’en-tête
        // Authorization. Il désigne la boutique et le client : Claude ne les
        // choisit jamais.
        authorization_token: jeton(session),
      },
    ],
    toolset: {
      type: "mcp_toolset",
      mcp_server_name: NOM_SERVEUR,
      default_config: { enabled: false },
      configs: Object.fromEntries(OUTILS_PERMIS.filter((nom) => permis.includes(nom)).map((nom) => [nom, { enabled: true }])),
    },
  };
}

// Le client MCP du SDK : une connexion au serveur pour cette réponse, ses
// outils listés (tools/list) puis convertis par mcpTools en outils du Tool
// Runner, qui les exécute (tools/call) quand Claude les demande. surOutil
// apprend le début et la fin de chaque appel, comme pour les outils d’Iris.
// fermer() coupe la connexion, une fois la réponse finie.
export async function outilsMcpLocaux(
  session: Session,
  surOutil?: (evenement: EvenementOutil) => void,
  adresse = MCP_KALYO_SHOP_URL!,
): Promise<{ outils: BetaRunnableTool[]; fermer: () => Promise<void> }> {
  const client = new Client({ name: "iris", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
  const transport = new StreamableHTTPClientTransport(new URL(adresse), {
    authProvider: { token: async () => jeton(session) },
  });
  await client.connect(transport);
  const { tools } = await client.listTools();

  // Les outils permis seulement, en mode strict comme ceux d’Iris : l’API
  // garantit que l’entrée de chaque appel respecte le schéma du serveur
  const permis = tools.filter((outil) => OUTILS_PERMIS.includes(outil.name));
  const appelant = { callTool: (params: { name: string; arguments?: Record<string, unknown> }) => client.callTool(params) as Promise<MCPCallToolResultLike> };
  const outils = mcpTools(permis, appelant, { strict: true }).map(
    (outil): BetaRunnableTool => ({
      ...outil,
      run: async (entree, contexte) => {
        const appel = contexte?.toolUse;
        if (appel) surOutil?.({ etat: "debut", appel });
        try {
          return await outil.run(entree, contexte);
        } finally {
          if (appel) surOutil?.({ etat: "fin", appel });
        }
      },
    }),
  );
  return { outils, fermer: () => client.close() };
}
