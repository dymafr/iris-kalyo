import type { Demande } from "./repondre.ts";
import type { Tri } from "./tri.ts";

// Quand le chat escalade : un produit abîmé ou défectueux, avec son numéro de
// commande, devient une réclamation. Le serveur du chat la confie au
// back-office (conseiller/), qui crée le dossier et ouvre la session d’Iris
// Réclamations. Le client, lui, ne voit que le statut de sa réclamation,
// jamais l’enquête de l’agent.

// L’adresse du back-office, sur le réseau interne de Kalyo
export const BACK_OFFICE = process.env.BACK_OFFICE_URL ?? "http://localhost:3400";

// Le tri qui appelle une réclamation
export const appelleUneReclamation = (tri: Tri): tri is Tri & { numeroCommande: string } =>
  tri.intention === "produit_abime" && tri.numeroCommande !== null;

// Confie la réclamation au back-office et rend son numéro de dossier. Un
// back-office injoignable ou qui refuse (commande d’un autre client) ne bloque
// pas le chat : la demande reste transmise au conseiller, sans dossier
export async function ouvrirReclamation({ boutique, client, question, piece }: Demande, tri: Tri & { numeroCommande: string }, adresse = BACK_OFFICE): Promise<string | undefined> {
  try {
    const reponse = await fetch(`${adresse}/api/reclamations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ boutique, client, commande: tri.numeroCommande, message: question, ...(piece && { piece }) }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!reponse.ok) return undefined;
    return ((await reponse.json()) as { id: string }).id;
  } catch {
    return undefined;
  }
}

// Ce que le client voit de sa réclamation : où elle en est, en une phrase.
// La décision n’est annoncée qu’une fois validée par un conseiller
export function statutPourLeClient({ statut, valideeLe }: { statut: string; valideeLe: string | null }): string {
  if (valideeLe) return "Décision prise : un conseiller de la boutique vous écrit";
  if (statut === "a_instruire") return "Ouverte, en attente d’instruction";
  return "En cours d’instruction";
}

// Lit le statut d’une réclamation au back-office, pour le client qui l’a
// ouverte, et pour lui seul
export async function lireStatut(boutique: string, client: string, id: string, adresse = BACK_OFFICE): Promise<{ id: string; statut: string } | undefined> {
  const reponse = await fetch(`${adresse}/api/reclamations/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(10_000) });
  if (!reponse.ok) return undefined;
  const dossier = (await reponse.json()) as { id: string; client: string; idBoutique: string; statut: string; valideeLe: string | null };
  if (dossier.client !== client || dossier.idBoutique !== boutique) return undefined;
  return { id: dossier.id, statut: statutPourLeClient(dossier) };
}
