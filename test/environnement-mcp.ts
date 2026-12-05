// Importé en premier par les tests du serveur MCP : le client du back-office,
// le SDK et src/outils-mcp.ts lisent ces variables quand leur module se charge.
// Des ports à eux, pour tourner en même temps que test/iris.test.ts, un secret
// de test, et la fausse API à la place de la vraie.
export const PORT_BACK_OFFICE = 3198;
export const PORT_FAUSSE_API = 3298;
export const PORT_MCP = 3398;
export const SECRET = "secret-de-test";

process.env.KALYO_SHOP_URL = `http://127.0.0.1:${PORT_BACK_OFFICE}`;
process.env.MCP_KALYO_SHOP_SECRET = SECRET;
process.env.MCP_KALYO_SHOP_URL = `http://127.0.0.1:${PORT_MCP}/mcp`;
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${PORT_FAUSSE_API}`;
process.env.ANTHROPIC_API_KEY = "cle-factice";
