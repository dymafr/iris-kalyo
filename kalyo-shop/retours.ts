import type { Commande, Retours } from "./base.ts";
import { ajouterJours, ajouterJoursOuvres, AUJOURDHUI, joursEntre } from "./dates.ts";

// Ce que le client peut encore retourner d’une commande, article par article,
// selon la politique de retour de la boutique. Le délai court à partir de la
// réception, lue dans le suivi du transporteur.
export function verifierRetour(commande: Commande, retours: Retours) {
  const { numero } = commande;
  const politique = retours.politique;
  if (commande.retour) {
    return { numero, dateDuJour: AUJOURDHUI, politique, retourDejaEnregistre: commande.retour };
  }

  const livraison = commande.colis?.evenements.find((evenement) => evenement.statut === "livree");
  const receptionLe = livraison?.le.slice(0, 10);
  if (!receptionLe) {
    return {
      numero,
      dateDuJour: AUJOURDHUI,
      politique,
      message: `Commande pas encore reçue : le délai de retour de ${retours.delai} jours courra à partir de sa réception.`,
      articles: commande.articles.map(({ nom, categorie }) => {
        const exclu = categorie && retours.categories[categorie]?.exclu;
        return exclu ? { article: nom, retour: "exclu", motif: exclu } : { article: nom, retour: "pas_encore_recu" };
      }),
    };
  }

  const jusquAu = ajouterJours(receptionLe, retours.delai);
  const horsDelai = AUJOURDHUI > jusquAu;
  const { delai, joursOuvres, remboursement } = retours.produitAbime;
  const abimeJusquAu = joursOuvres ? ajouterJoursOuvres(receptionLe, delai) : ajouterJours(receptionLe, delai);

  return {
    numero,
    dateDuJour: AUJOURDHUI,
    politique,
    receptionLe,
    articles: commande.articles.map(({ nom, quantite, categorie }) => {
      const regle = categorie ? retours.categories[categorie] : undefined;
      if (regle?.exclu) return { article: nom, quantite, retour: "exclu", motif: regle.exclu };
      if (horsDelai) return { article: nom, quantite, retour: "hors_delai", jusquAu };
      return {
        article: nom,
        quantite,
        retour: "possible",
        jusquAu,
        joursRestants: joursEntre(AUJOURDHUI, jusquAu),
        conditions: regle?.conditions ?? retours.conditions,
      };
    }),
    // Un produit arrivé abîmé ne suit pas la procédure de retour : il se signale
    produitAbime: { signalerJusquAu: abimeJusquAu, delaiDepasse: AUJOURDHUI > abimeJusquAu, remboursement },
    frais: retours.frais,
    remboursement: retours.remboursement,
    notes: retours.notes,
  };
}
