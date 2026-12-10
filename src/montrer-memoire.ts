import Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsActor } from "@anthropic-ai/sdk/resources/beta/memory-stores/memory-versions";
import { memoireDuClient } from "./memoire.ts";
import { chargerDossier } from "./reclamations.ts";

// La mémoire du client d’un dossier, telle que la prochaine session la lira :
// chaque fiche, son contenu, et qui l’a écrite (une session, une clé d’API, un
// membre dans la Console). Aucun jeton : ces appels ne lisent que le store.
//   npm run memoire -- KS-104950-2
const dossier = chargerDossier(process.argv[2] ?? "KS-104950");
const anthropic = new Anthropic();

const auteur = (acteur?: BetaManagedAgentsActor) =>
  acteur?.type === "session_actor" ? `la session ${acteur.session_id}` : acteur?.type === "api_actor" ? "une clé d’API" : acteur ? "la Console" : "inconnu";
const date = (iso: string) => new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "short" });

const { store, cree } = await memoireDuClient(anthropic, dossier);
console.log(`Mémoire de ${dossier.client} chez ${dossier.boutique} : ${store.name} (${store.id})${cree ? ", créée à l’instant" : ""}`);
const fiches = [];
for await (const fiche of anthropic.beta.memoryStores.memories.list(store.id, { path_prefix: "/", view: "full" })) {
  if (fiche.type === "memory") fiches.push(fiche);
}
if (fiches.length === 0) console.log("Aucune fiche : la mémoire est vide.");
for (const fiche of fiches) {
  // L’historique de la fiche, du plus récent au plus ancien : chaque écriture
  // garde sa version
  const versions = [];
  for await (const version of anthropic.beta.memoryStores.memoryVersions.list(store.id, { memory_id: fiche.id })) versions.push(version);
  console.log(`\n${fiche.path} · ${fiche.content_size_bytes} octets · ${versions.length} version(s)`);
  for (const version of versions) console.log(`  ${version.operation} le ${date(version.created_at)} par ${auteur(version.created_by)}`);
  console.log(`\n${(fiche.content ?? "").trim().replace(/^/gm, "  │ ")}`);
}
