import { creerServeurMcpHttp } from "./app.ts";

// Le serveur MCP du back-office de Kalyo Shop, lancé à part. Ses outils
// appellent le back-office (npm run kalyo-shop, KALYO_SHOP_URL).
//   npm run mcp-kalyo-shop, puis http://localhost:3300/mcp
const PORT = Number(process.env.MCP_KALYO_SHOP_PORT ?? 3300);

// Le secret qui signe les jetons d’accès : le même que celui du serveur d’Iris.
// Un secret court se devine : le serveur refuse de démarrer avec.
const secret = process.env.MCP_KALYO_SHOP_SECRET;
if (!secret || secret.length < 32) {
  console.error("MCP_KALYO_SHOP_SECRET absent ou trop court (32 caractères au moins) : openssl rand -base64 32");
  process.exit(1);
}

// Le nom public du serveur, une fois déployé (deploiement/) : il écoute alors
// toutes les interfaces de son conteneur, derrière le proxy HTTPS, et
// n’accepte que les requêtes adressées à ce nom. Sinon, ce poste seulement.
const hote = process.env.MCP_KALYO_SHOP_HOTE;

const app = creerServeurMcpHttp({ secret, hote });
await app.listen({ host: hote ? "0.0.0.0" : "127.0.0.1", port: PORT });
console.log(`Serveur MCP du back-office sur le port ${PORT}, pour ${hote ?? "ce poste seulement"} (/mcp)`);
