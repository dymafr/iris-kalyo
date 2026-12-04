import { readdirSync, readFileSync } from "node:fs";

// La base du back-office : un fichier JSON par boutique, dans kalyo-shop/base/,
// avec ses règles de retour et ses commandes

export type Statut = "en_preparation" | "expediee" | "en_transit" | "en_livraison" | "livree";

export interface Article {
  ref: string;
  nom: string;
  prix: number;
  quantite: number;
  categorie?: string; // une catégorie qui a ses propres règles de retour
}

export interface Commande {
  numero: string;
  client: string;
  passeeLe: string;
  destinataire: string;
  articles: Article[];
  // instructions : le texte libre que le client a saisi à la commande
  livraison: { mode: string; prix: number; instructions?: string };
  total: number;
  // Le colis, une fois la commande expédiée : chaque étape du suivi porte le
  // statut où elle met la commande
  colis?: {
    transporteur: string;
    numeroSuivi: string;
    // La page de suivi publique du colis, sur le site du transporteur, s’il en a
    // une : elle détaille ses incidents de transport
    lienSuivi?: string;
    prevueLe: string;
    evenements: { le: string; lieu: string; etape: string; statut: Statut }[];
  };
  // Un retour déjà enregistré
  retour?: { demandeLe: string; recuLe: string | null; rembourseLe: string | null };
}

// Les règles de retour d’une boutique, tirées de sa politique de retour
export interface Retours {
  politique: string;
  delai: number; // en jours, à compter de la réception
  conditions: string;
  categories: Record<string, { exclu?: string; conditions?: string }>;
  // Un produit arrivé abîmé : le délai pour le signaler, et ce qui est remboursé
  produitAbime: { delai: number; joursOuvres: boolean; remboursement?: string };
  frais: string;
  remboursement: string;
  notes: string[];
}

export interface Boutique {
  retours: Retours;
  commandes: Commande[];
}

export const BOUTIQUES = readdirSync("kalyo-shop/base").map((fichier) => fichier.replace(".json", ""));

export function lireBoutique(slug: string): Boutique {
  return JSON.parse(readFileSync(`kalyo-shop/base/${slug}.json`, "utf8")) as Boutique;
}

export function commandesDuClient(boutique: string, client: string): Commande[] {
  return lireBoutique(boutique).commandes.filter((commande) => commande.client === client);
}

// Une commande n’est trouvée que dans les commandes du client, dans sa
// boutique : celle d’un autre client est introuvable, comme une commande qui
// n’existe pas
export function trouverCommande(boutique: string, client: string, numero: string): Commande | undefined {
  return commandesDuClient(boutique, client).find((commande) => commande.numero === numero);
}

// Le statut d’une commande : celui de la dernière étape de son suivi
export function statutDe(commande: Commande): Statut {
  return commande.colis?.evenements.at(-1)?.statut ?? "en_preparation";
}
