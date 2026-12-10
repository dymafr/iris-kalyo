import { AUJOURDHUI } from "../kalyo-shop/dates.ts";
import { trouverCommande } from "../kalyo-shop/base.ts";
import { chargerBoutique } from "./prompt.ts";
import type { Dossier } from "./reclamations.ts";

// L’avoir d’un dossier : ce que la boutique doit au client, une fois le
// remboursement accordé par un conseiller. Tout ce qui s’y chiffre vient du
// back-office et se calcule ici ; Claude ne fait que la mise en page.
export interface Avoir {
  numero: string;
  emisLe: string;
  boutique: string;
  client: string;
  commande: { numero: string; passeeLe: string };
  motif: string;
  lignes: { ref: string; article: string; prixUnitaire: string; quantite: number; total: string }[];
  totalTTC: string;
}

export const euros = (montant: number) =>
  new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(montant).replace(/ | /g, " ");
const date = (jour: string) => new Date(`${jour}T12:00:00Z`).toLocaleDateString("fr-FR", { dateStyle: "long", timeZone: "Europe/Paris" });

// Le numéro de l’avoir découle de la commande : un seul avoir par dossier
export const numeroAvoir = (commande: string) => `AV-${commande}`;

// Rembourse les articles accordés, en entier, au prix payé
export function preparerAvoir(dossier: Dossier, refs: string[], motif: string): Avoir {
  const commande = trouverCommande(dossier.boutique, dossier.client, dossier.commande);
  if (!commande) throw new Error(`Commande ${dossier.commande} introuvable dans le back-office`);
  const lignes = refs.map((ref) => {
    const article = commande.articles.find((candidat) => candidat.ref === ref);
    if (!article) {
      throw new Error(`${ref} n’est pas dans la commande ${commande.numero} : ${commande.articles.map((a) => a.ref).join(", ")}`);
    }
    return article;
  });
  // Les montants en centimes, pour ne rien perdre à l’arrondi
  const centimes = lignes.reduce((total, article) => total + Math.round(article.prix * 100) * article.quantite, 0);
  return {
    numero: numeroAvoir(commande.numero),
    emisLe: date(AUJOURDHUI),
    boutique: chargerBoutique(dossier.boutique).nom,
    client: commande.destinataire,
    commande: { numero: commande.numero, passeeLe: date(commande.passeeLe) },
    motif,
    lignes: lignes.map((article) => ({
      ref: article.ref,
      article: article.nom,
      prixUnitaire: euros(article.prix),
      quantite: article.quantite,
      total: euros(article.prix * article.quantite),
    })),
    totalTTC: euros(centimes / 100),
  };
}

// Le nom du fichier que Claude doit rendre
export const fichierAvoir = (avoir: Avoir) => `avoir-${avoir.commande.numero}.pdf`;

// La consigne : les données de l’avoir, et ce qu’on attend du fichier. Rien ne
// nomme la Skill : sa description suffit à ce que Claude la charge
export function consigneAvoir(avoir: Avoir): string {
  return [
    "Crée l’avoir ci-dessous en PDF : une page A4, en français.",
    "Reprends tels quels les montants, les références et les dates : ils viennent du back-office. Ne recalcule rien, n’ajoute aucun montant.",
    `Nomme le fichier ${fichierAvoir(avoir)}, copie-le dans $OUTPUT_DIR et liste ce dossier dans la même commande.`,
    "",
    "<avoir>",
    JSON.stringify(avoir, null, 2),
    "</avoir>",
  ].join("\n");
}
