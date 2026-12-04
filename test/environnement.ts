// Importé en premier par les tests qui appellent Iris : le SDK et le client du
// back-office lisent ces variables quand leur module se charge. Aucune vraie
// clé, aucun appel à l’API : le SDK parle à la fausse API, en local.
export const PORT_BACK_OFFICE = 3199;
export const PORT_FAUSSE_API = 3299;

process.env.KALYO_SHOP_URL = `http://127.0.0.1:${PORT_BACK_OFFICE}`;
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${PORT_FAUSSE_API}`;
process.env.ANTHROPIC_API_KEY = "cle-factice";
