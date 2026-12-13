import Anthropic from "@anthropic-ai/sdk";
import { creerClient } from "./client.ts";
import { CLE_A_LA_MAIN, DEPENSE_A_LA_MAIN, controlerBarriere, controlerBoutiques, controlerCles, controlerDebits, controlerEspace, controlerRessources, controlerNuit, controlerVersion, type Point } from "./production.ts";

// La liste de contrôle d’une mise en production. Code de sortie 1 si un point
// est à corriger. Aucune dépense : des fichiers, l’environnement, des lectures.
//   npm run production -- avant [--simulation]
//       sur le poste, avant de déployer. Les limites de débit se lisent avec la
//       clé Admin (ANTHROPIC_ADMIN_KEY, IRIS_ESPACE_PRODUCTION) ; --simulation :
//       une fausse API Rate Limits, aux valeurs réglées dans la Console
//   npm run production -- en-ligne
//       dans le conteneur d’Iris, avec son environnement ; sur le VPS :
//       docker compose exec iris npm run production -- en-ligne
const [commande] = process.argv.slice(2);
const points: Point[] = [];
if (commande === "avant") {
  points.push(...controlerBoutiques(), controlerVersion(), controlerNuit(), controlerBarriere());
  if (process.argv.includes("--simulation")) {
    // L’API Admin demande une organisation : celle de la formation est individuelle
    const { demarrerFausseApiLimites, ESPACE_SIMULE } = await import("./fausse-api-limites.ts");
    const fausse = await demarrerFausseApiLimites();
    points.push(...(await controlerDebits(new Anthropic({ apiKey: "cle-admin-factice", baseURL: fausse.url }), ESPACE_SIMULE.id)));
    await fausse.fermer();
  } else {
    const cle = process.env.ANTHROPIC_ADMIN_KEY;
    const espace = process.env.IRIS_ESPACE_PRODUCTION;
    if (cle && espace) points.push(...(await controlerDebits(new Anthropic({ apiKey: cle }), espace)));
    else points.push({ libelle: "Limites de débit de l’espace", etat: "à corriger", detail: "ANTHROPIC_ADMIN_KEY et IRIS_ESPACE_PRODUCTION manquent" });
  }
  points.push(DEPENSE_A_LA_MAIN);
} else if (commande === "en-ligne") {
  points.push(...controlerCles());
  const client = creerClient();
  const espace = await controlerEspace(client, process.env.IRIS_ESPACE_ATTENDU);
  points.push(espace);
  if (espace.etat === "ok") points.push(...(await controlerRessources(client)));
  points.push(CLE_A_LA_MAIN);
} else {
  console.error("Usage : npm run production -- avant [--simulation] | en-ligne");
  process.exit(2);
}

const MARQUES = { ok: "✓", "à corriger": "✗", "à la main": "☐" } as const;
for (const { libelle, etat, detail } of points) console.log(`${MARQUES[etat]} ${libelle} : ${detail}`);
const aCorriger = points.filter(({ etat }) => etat === "à corriger").length;
const aLaMain = points.filter(({ etat }) => etat === "à la main").length;
console.log(`\n${aCorriger ? `${aCorriger} point(s) à corriger` : "Rien à corriger"}${aLaMain ? ` ; ${aLaMain} point(s) à vérifier à la main` : ""}`);
if (aCorriger) process.exitCode = 1;
