// Vérifie l’installation : TypeScript tourne, et la clé d’API est lue dans .env
const cle = process.env.ANTHROPIC_API_KEY;

if (cle) {
  console.log("Iris est installée : la clé d’API est chargée.");
} else {
  console.log("Clé absente : copiez .env.example en .env, puis collez-y votre clé.");
}
