import { type Commande, statutDe } from "./base.ts";
import { AUJOURDHUI, joursOuvresEntre } from "./dates.ts";

// Le suivi du colis d’une commande, tel que le transporteur le donne, avec la
// date du jour et le retard éventuel, compté en jours ouvrés
export function suivreColis(commande: Commande) {
  const { numero, colis } = commande;
  if (!colis) {
    return { numero, dateDuJour: AUJOURDHUI, statut: statutDe(commande), message: "La commande n’est pas encore expédiée." };
  }
  const livraison = colis.evenements.find((evenement) => evenement.statut === "livree");
  const livreeLe = livraison?.le.slice(0, 10) ?? null;
  const enRetard = !livreeLe && AUJOURDHUI > colis.prevueLe;
  return {
    numero,
    dateDuJour: AUJOURDHUI,
    statut: statutDe(commande),
    transporteur: colis.transporteur,
    numeroSuivi: colis.numeroSuivi,
    // La page du colis sur le site du transporteur, s’il en a une
    ...(colis.lienSuivi && { lienSuivi: colis.lienSuivi }),
    livraisonPrevue: colis.prevueLe,
    livreeLe,
    joursOuvresDeRetard: enRetard ? joursOuvresEntre(colis.prevueLe, AUJOURDHUI) : 0,
    evenements: colis.evenements,
  };
}
