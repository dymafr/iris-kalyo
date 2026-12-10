import type Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsMemoryStore } from "@anthropic-ai/sdk/resources/beta/memory-stores/memory-stores";
import { chargerBoutique } from "./prompt.ts";
import type { Dossier } from "./reclamations.ts";

// La mémoire d’Iris Réclamations : un store par client et par boutique. Il
// garde, d’une session à l’autre, une fiche par dossier instruit. Un store est
// visible de tout l’espace de travail ; un client n’en lit jamais un autre, car
// chaque session ne reçoit que le sien.

// Le nom du store, en minuscules sans accent : il devient le nom du dossier
// monté dans le bac à sable (/mnt/memory/<nom>/)
export function nomMemoire(dossier: Pick<Dossier, "boutique" | "client">): string {
  return `historique-${dossier.boutique}-${dossier.client}`
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
}

// Le store du client, retrouvé par ses métadonnées ; créé à son premier dossier
export async function memoireDuClient(client: Anthropic, dossier: Dossier): Promise<{ store: BetaManagedAgentsMemoryStore; cree: boolean }> {
  for await (const store of client.beta.memoryStores.list()) {
    if (store.metadata.boutique === dossier.boutique && store.metadata.client === dossier.client) return { store, cree: false };
  }
  const boutique = chargerBoutique(dossier.boutique);
  const store = await client.beta.memoryStores.create({
    name: nomMemoire(dossier),
    description: `L’historique des réclamations du client ${dossier.client} chez ${boutique.nom} : une fiche par dossier instruit.`,
    metadata: { boutique: dossier.boutique, client: dossier.client },
  });
  return { store, cree: true };
}

// La fiche d’un dossier, dans le store : un fichier par dossier, jamais réécrit
export const ficheDuDossier = (dossier: Pick<Dossier, "id">) => `/reclamations/${dossier.id}.md`;

// Ce que la session dit à l’agent de cette mémoire (4 096 caractères au plus),
// en plus du nom et de la description du store
export function consigneMemoire(dossier: Dossier): string {
  return [
    `L’historique de ${dossier.client} : une fiche par dossier déjà instruit. Lis-les toutes avant de conclure.`,
    `À la fin, écris la fiche de ce dossier, ${ficheDuDossier(dossier).slice(1)}, et ne touche pas aux autres.`,
  ].join(" ");
}

// La mémoire, telle que la session la reçoit dans ses ressources : en lecture
// et en écriture, puisque l’agent y ajoute sa fiche
export function ressourceMemoire(store: Pick<BetaManagedAgentsMemoryStore, "id">, dossier: Dossier) {
  return { type: "memory_store" as const, memory_store_id: store.id, access: "read_write" as const, instructions: consigneMemoire(dossier) };
}
