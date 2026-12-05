import { parseArgs } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { creerJeton } from "../mcp-kalyo-shop/jeton.ts";

// Le serveur MCP du back-office essayé par un client MCP, celui du SDK : ce que
// ferait n’importe quelle application de Kalyo. Le serveur (npm run
// mcp-kalyo-shop) et le back-office (npm run kalyo-shop) doivent tourner.
//   npm run client-mcp -- [--boutique atelier-lumen] --client elise [--commande KS-105006] [--autre KS-104823]
const { values } = parseArgs({
  options: {
    boutique: { type: "string", default: "atelier-lumen" },
    client: { type: "string" },
    commande: { type: "string", default: "KS-105006" },
    // La commande d’un autre client, que le jeton ne laisse pas lire
    autre: { type: "string", default: "KS-104823" },
  },
});
const ADRESSE = new URL(process.env.MCP_KALYO_SHOP_URL ?? "http://localhost:3300/mcp");
const secret = process.env.MCP_KALYO_SHOP_SECRET;
if (!values.client || !secret) {
  console.error("Usage : npm run client-mcp -- --client elise (MCP_KALYO_SHOP_SECRET dans le .env)");
  process.exit(1);
}

// Le jeton de la session : la boutique et le client, signés par le secret
const jeton = creerJeton({ boutique: values.boutique, client: values.client }, secret);

// Un client MCP, et le transport Streamable HTTP vers l’adresse du serveur.
// authProvider donne le jeton : le transport le met dans l’en-tête
// Authorization de chaque requête. versionNegotiation auto : le client demande
// au serveur les révisions qu’il parle (server/discover), et prend la plus récente.
const client = new Client({ name: "client-mcp", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
const transport = new StreamableHTTPClientTransport(ADRESSE, { authProvider: { token: async () => jeton } });
await client.connect(transport);
const serveur = client.getServerVersion();
console.log(`Connecté à ${serveur?.name} ${serveur?.version} (${ADRESSE}), révision ${client.getProtocolEra() === "modern" ? "2026-07-28" : "2025 ou avant"}`);
console.log(`Session du jeton : ${values.client} dans ${values.boutique}\n`);

// tools/list : ce que le serveur propose, avec le schéma de chaque entrée
const { tools } = await client.listTools();
console.log(`${tools.length} outils :`);
for (const outil of tools) {
  const proprietes = Object.keys(outil.inputSchema.properties ?? {});
  console.log(`  ${outil.name} (${outil.title}) : entrée ${proprietes.join(", ") || "vide"}, lecture seule : ${outil.annotations?.readOnlyHint}`);
}
console.log(`\nSchéma d’entrée de suivre_commande : ${JSON.stringify(tools.find((outil) => outil.name === "suivre_commande")?.inputSchema)}`);

// tools/call : le nom de l’outil et ses arguments, rien d’autre
async function appeler(name: string, args: Record<string, unknown>) {
  const resultat = await client.callTool({ name, arguments: args });
  const texte = resultat.content.map((bloc) => (bloc.type === "text" ? bloc.text : `[${bloc.type}]`)).join("\n");
  const lignes = texte.split("\n");
  console.log(`\n${name} ${JSON.stringify(args)} → isError : ${resultat.isError ?? false}`);
  for (const ligne of lignes.slice(0, 14)) console.log(`  | ${ligne}`);
  if (lignes.length > 14) console.log(`  | … (${lignes.length} lignes en tout)`);
}

await appeler("suivre_commande", { numero_commande: values.commande });
// La commande d’un autre client : le jeton ne la laisse pas lire
await appeler("lire_commande", { numero_commande: values.autre });
// Un argument de plus, pour désigner un autre client : refusé par le schéma
await appeler("lister_commandes", { client: "lea" });
await client.close();

// Sans jeton, le serveur refuse la connexion elle-même
try {
  const sansJeton = new Client({ name: "client-mcp", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
  await sansJeton.connect(new StreamableHTTPClientTransport(ADRESSE));
  console.log("\nSans jeton : connecté (inattendu)");
} catch (erreur) {
  console.log(`\nSans jeton : ${(erreur as Error).message}`);
}
