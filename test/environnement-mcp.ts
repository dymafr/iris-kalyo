// Importé en premier par les tests du serveur MCP : le client du back-office
// lit son adresse quand son module se charge. Des ports à eux, pour tourner en
// même temps que test/iris.test.ts, et un secret de test.
export const PORT_BACK_OFFICE = 3198;
export const PORT_MCP = 3398;
export const SECRET = "secret-de-test";

process.env.KALYO_SHOP_URL = `http://127.0.0.1:${PORT_BACK_OFFICE}`;
process.env.MCP_KALYO_SHOP_SECRET = SECRET;
