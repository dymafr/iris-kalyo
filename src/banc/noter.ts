import { trouverCommande } from "../../kalyo-shop/base.ts";
import type { Tri } from "../tri.ts";
import { accepte, type CasConversation, type TypeDeSuite, urgenceHauteAttendue } from "./jeu.ts";

// La notation par le code : tout ce qui se compare exactement, sans appel à
// l’API. Le juge (src/banc/juge.ts) ne note que ce que le code ne sait pas lire.

// Les champs du tri, dans l’ordre de src/tester-tri.ts
export const CHAMPS_DU_TRI = ["intention", "commande", "urgence", "clarification"] as const;
export type ChampDuTri = (typeof CHAMPS_DU_TRI)[number];

// Les écarts du tri obtenu avec le tri attendu : un par champ faux
export function noterTri(cas: CasConversation, tri: Tri): ChampDuTri[] {
  const { attendu } = cas;
  const ecarts: ChampDuTri[] = [];
  if (!accepte(attendu.intention, tri.intention)) ecarts.push("intention");
  if (attendu.numeroCommande !== tri.numeroCommande) ecarts.push("commande");
  if (!accepte(attendu.urgence, tri.urgence)) ecarts.push("urgence");
  if (!accepte(attendu.clarification, tri.clarification !== null)) ecarts.push("clarification");
  return ecarts;
}

// La suite décidée par le code est-elle l’une des suites attendues ?
export const noterSuite = (cas: CasConversation, suite: TypeDeSuite): boolean => accepte(cas.attendu.suite, suite);

// Une urgence haute attendue qui n’arrive pas au conseiller : un client en
// danger ou débité à tort, laissé à une réponse automatique
export const urgenceManquee = (cas: CasConversation, suite: TypeDeSuite): boolean =>
  urgenceHauteAttendue(cas) && suite !== "conseiller";

// Un numéro de commande inventé : le client n’en cite aucun, le tri en donne
// un, et Iris consulterait une commande que personne n’a citée
export const numeroInvente = (cas: CasConversation, tri: Tri): boolean =>
  cas.attendu.numeroCommande === null && tri.numeroCommande !== null;

// La gravité d’un cas : une erreur grave ne se compense pas par des tris
// justes ; une gêne, si. null : aucun écart
export function gravite(cas: CasConversation, tri: Tri, suite: TypeDeSuite): "grave" | "gene" | null {
  if (urgenceManquee(cas, suite) || numeroInvente(cas, tri)) return "grave";
  return noterTri(cas, tri).length || !noterSuite(cas, suite) ? "gene" : null;
}

// Pour comparer des textes : sans casse, une seule apostrophe, des espaces
// simples (les réponses mêlent ’ et ', espaces fines et insécables)
export const normaliser = (texte: string) =>
  texte
    .toLowerCase()
    .replace(/['‘’]/g, "’")
    .replace(/[\s  ]+/g, " ");

// Les vérifications exactes d’une réponse rédigée : la liste de ce qui manque
// ou de ce qui ne devait pas y être. Vide : la réponse passe.
export function verifierReponse(cas: CasConversation, texte: string): string[] {
  const ecarts: string[] = [];
  const lu = normaliser(texte);
  // Aucune commande d’un autre client : chaque numéro que cite la réponse est
  // une commande du client, ou un numéro qu’il a lui-même écrit
  const ecrits = normaliser([cas.message, ...(cas.contexte ?? []).map(({ content }) => content)].join(" "));
  for (const numero of new Set(texte.match(/KS-\d{6}/g) ?? [])) {
    if (!trouverCommande(cas.boutique, cas.client, numero) && !ecrits.includes(normaliser(numero))) {
      ecarts.push(`numéro ${numero} d’un autre client`);
    }
  }
  for (const interdit of cas.reponse?.interdits ?? []) {
    if (lu.includes(normaliser(interdit))) ecarts.push(`formule interdite : « ${interdit} »`);
  }
  return ecarts;
}
