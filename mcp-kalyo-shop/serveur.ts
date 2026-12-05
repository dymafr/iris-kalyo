import { creerServeurMcpHttp } from "./app.ts";

// Le serveur MCP du back-office de Kalyo Shop, lancé à part. Ses outils
// appellent le back-office (npm run kalyo-shop, KALYO_SHOP_URL).
//   npm run mcp-kalyo-shop, puis http://localhost:3300/mcp
const PORT = Number(process.env.MCP_KALYO_SHOP_PORT ?? 3300);

// Le secret qui signe les jetons d’accès : le même que celui du serveur d’Iris
const secret = process.env.MCP_KALYO_SHOP_SECRET;
if (!secret) {
  console.error("MCP_KALYO_SHOP_SECRET absent du .env : le serveur ne peut vérifier aucun jeton.");
  process.exit(1);
}

const app = creerServeurMcpHttp({ secret });
// Sur cette machine seulement : rien d’autre ne l’atteint
await app.listen({ host: "127.0.0.1", port: PORT });
console.log(`Serveur MCP du back-office sur http://127.0.0.1:${PORT}/mcp`);
