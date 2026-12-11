import { parseArgs } from "node:util";
import { creerClient } from "./client.ts";
import { demarrerFausseApi, type ReponseFausse } from "./fausse-api.ts";
import { classerPanne, FileAttente, FileSaturee, observerLimites } from "./file-attente.ts";
import { mediane } from "./couts.ts";
import { MODELE } from "./repondre.ts";

// Un pic de messages contre la fausse API, sans rien dépenser ni toucher aux
// limites de l’organisation :
//   npm run charge -- --clients 60 [--sans-file] [--capacite 6] [--palier 5] [--attente-max 20]
// La fausse API accepte au plus --capacite requêtes par seconde, et répond au
// delà 429 rampe (ramp_limit_exceeded, retry-after: 1), comme l’API après une
// hausse trop brusque. Chaque réponse acceptée prend 800 ms. Les clients
// arrivent en deux secondes.
//   - Sans file (--sans-file) : chaque client part aussitôt, avec les nouvelles
//     tentatives du SDK ; ceux que les 429 arrêtent reçoivent la réponse de secours.
//   - Avec la file (src/file-attente.ts) : quatre réponses en cours au départ,
//     la moitié après un 429, un cran de plus par palier sans 429 (--palier,
//     en secondes : 60 en production, 5 ici pour un essai court), et la
//     réponse de secours au-delà de --attente-max clients en attente.

const { values } = parseArgs({
  options: {
    clients: { type: "string", default: "60" },
    capacite: { type: "string", default: "6" },
    palier: { type: "string", default: "5" },
    "attente-max": { type: "string", default: "20" },
    "sans-file": { type: "boolean", default: false },
  },
});
const clients = Number(values.clients);
const capacite = Number(values.capacite);
const palier = Number(values.palier) * 1000;

// La fausse API : les départs de la dernière seconde, comptés
const departs: number[] = [];
let limites = 0;
const api = await demarrerFausseApi(
  (): ReponseFausse => {
    const maintenant = performance.now();
    while (departs.length && (departs[0] ?? 0) < maintenant - 1000) departs.shift();
    if (departs.length >= capacite) {
      limites += 1;
      return {
        erreur: {
          statut: 429,
          type: "rate_limit_error",
          message: `Ramp limit exceeded: your usage is increasing too quickly (${capacite} requests per second in this test)`,
          details: { error_code: "ramp_limit_exceeded" },
        },
        entetes: { "retry-after": "1" },
      };
    }
    departs.push(maintenant);
    return { message: { content: [{ type: "text", text: "Bonjour, votre colis arrive demain." }], stop_reason: "end_turn" }, delai: 800 };
  },
  { port: 3201, journal: () => {} },
);

const file = new FileAttente({ depart: 4, max: 16, palier, attenteMax: Number(values["attente-max"]) });
// Avec la file, le client lui signale chaque 429, comme celui de la boucle d’Iris
const anthropic = creerClient({
  baseURL: api.url,
  apiKey: "cle-factice",
  ...(!values["sans-file"] && { fetch: observerLimites(file) }),
});
const repondre = () =>
  anthropic.messages.create({ model: MODELE, max_tokens: 200, messages: [{ role: "user", content: "Où en est ma commande ?" }] });

const attentes: number[] = [];
const issues = { servis: 0, "secours (file pleine)": 0, "secours (limite)": 0 };
let placeMax = 0;
const debut = performance.now();
await Promise.all(
  Array.from({ length: clients }, async (_, rang) => {
    await new Promise((partir) => setTimeout(partir, (rang * 2000) / clients));
    const arrivee = performance.now();
    try {
      if (values["sans-file"]) {
        await repondre();
      } else {
        await file.executer(
          async () => {
            attentes.push(performance.now() - arrivee);
            return repondre();
          },
          (place) => void (placeMax = Math.max(placeMax, place)),
        );
      }
      issues.servis += 1;
    } catch (erreur) {
      if (erreur instanceof FileSaturee) {
        issues["secours (file pleine)"] += 1;
        return;
      }
      const panne = classerPanne(erreur);
      if (panne !== "rampe" && panne !== "limite") throw erreur;
      issues["secours (limite)"] += 1;
    }
  }),
);
await api.fermer();

const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
console.log(`${clients} clients en 2 s, ${values["sans-file"] ? "sans file" : "avec la file d’attente"} ; capacité de la fausse API : ${capacite} requêtes par seconde\n`);
for (const [issue, nombre] of Object.entries(issues)) console.log(`  ${issue.padEnd(24)} ${nombre}`);
console.log(`\n429 renvoyés par la fausse API : ${limites} (nouvelles tentatives du SDK comprises)`);
if (!values["sans-file"]) {
  console.log(`Attente dans la file : médiane ${s(mediane(attentes))}, au plus ${s(Math.max(0, ...attentes))} ; place la plus loin : ${placeMax}`);
  console.log(`Réponses en cours : 4 au départ, ${file.compteurs.limiteMin} au plus bas, ${file.limite} à la fin`);
}
console.log(`Durée : ${s(performance.now() - debut)}`);
