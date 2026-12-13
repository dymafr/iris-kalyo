import { existsSync, readFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import { ajouterEnTete } from "./documents.ts";

// Une fiche du catalogue d’une boutique
export interface Produit {
  ref: string;
  nom: string;
  marque: string;
  categorie: string;
  prix: number;
  poids: number; // en grammes
  caracteristiques: string[];
  disponibilite: string;
}

interface Gammes {
  taille: number;
  marques: string[];
  couleurs: string[];
  disponibilites: string[];
  gammes: {
    code: string;
    categorie: string;
    type: string;
    modeles: string[];
    variantes: string[];
    prix: [number, number];
    poids: [number, number];
    caracteristiques: string[];
  }[];
  produits: Produit[];
}

// Un générateur pseudo-aléatoire à graine fixe (mulberry32) : le catalogue
// généré est le même à chaque lancement
export function generateur(graine: number) {
  let etat = graine;
  return () => {
    etat = (etat + 0x6d2b79f5) | 0;
    let t = Math.imul(etat ^ (etat >>> 15), 1 | etat);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Le catalogue de démonstration d’une boutique, tiré de boutiques/<slug>/gammes.json :
// les produits écrits à la main, puis des milliers de fiches générées. Une
// boutique sans gammes n’a pas de catalogue.
const catalogues = new Map<string, Produit[]>();
export function chargerCatalogue(boutique: string): Produit[] {
  const chemin = `boutiques/${boutique}/gammes.json`;
  if (!existsSync(chemin)) return [];
  const dejaCharge = catalogues.get(boutique);
  if (dejaCharge) return dejaCharge;

  const { taille, marques, couleurs, disponibilites, gammes, produits }: Gammes = JSON.parse(
    readFileSync(chemin, "utf8"),
  );
  const hasard = generateur(2026);
  const choisir = <T>(liste: T[]): T => liste[Math.floor(hasard() * liste.length)] as T;
  const entre = ([min, max]: [number, number]) => min + hasard() * (max - min);

  const catalogue = [...produits];
  for (let numero = 2; catalogue.length < taille; numero++) {
    const gamme = choisir(gammes);
    // Quatre caractéristiques différentes, tirées une à une parmi celles de la gamme
    const restantes = [...gamme.caracteristiques];
    const caracteristiques = [1, 2, 3, 4].map(
      () => restantes.splice(Math.floor(hasard() * restantes.length), 1)[0] as string,
    );
    catalogue.push({
      ref: `BB-${gamme.code}-${String(numero).padStart(5, "0")}`,
      nom: `${gamme.type} ${choisir(gamme.modeles)} ${choisir(gamme.variantes)}, ${choisir(couleurs)}`,
      marque: choisir(marques),
      categorie: gamme.categorie,
      prix: Math.floor(entre(gamme.prix)) + 0.9,
      poids: Math.round(entre(gamme.poids) / 10) * 10,
      caracteristiques,
      disponibilite: choisir(disponibilites),
    });
  }
  catalogues.set(boutique, catalogue);
  return catalogue;
}

const euros = (prix: number) => `${prix.toFixed(2).replace(".", ",")} €`;

// Une fiche en quelques lignes de texte : l’en-tête, une ligne par
// caractéristique, puis le poids et la disponibilité
export function lignesProduit(produit: Produit): string[] {
  return [
    `${produit.nom} · ${produit.marque} · ${produit.categorie} · ${euros(produit.prix)} · réf. ${produit.ref}`,
    ...produit.caracteristiques.map((caracteristique) => `${caracteristique[0]?.toUpperCase()}${caracteristique.slice(1)}.`),
    `Poids : ${produit.poids} g. ${produit.disponibilite}`,
  ];
}

// Les mots d’un texte, en minuscules et sans accents, ramenés au singulier
// (« Cartouches » devient « cartouche »), sans les mots courts ni les mots vides
const MOTS_VIDES = new Set(
  "les des une est pas pour avec dans sur par que qui quoi quel quelle vous votre vos nous mon mes elle ils sont aux ces cette cet bonjour merci peut peux faut".split(" "),
);
export function mots(texte: string): string[] {
  return (texte.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((mot) => mot.length > 2 && !MOTS_VIDES.has(mot))
    .map((mot) => mot.replace(/[sx]$/, ""));
}

// L’index de recherche : les mots du nom et de la fiche de chaque produit,
// calculés une fois par boutique
const index = new Map<string, { produit: Produit; dansLeNom: Set<string>; dansLaFiche: Set<string> }[]>();
function indexer(boutique: string) {
  const dejaIndexe = index.get(boutique);
  if (dejaIndexe) return dejaIndexe;
  const fiches = chargerCatalogue(boutique).map((produit) => ({
    produit,
    dansLeNom: new Set(mots(produit.nom)),
    dansLaFiche: new Set(mots(lignesProduit(produit).join(" "))),
  }));
  index.set(boutique, fiches);
  return fiches;
}

// Une recherche locale, sans API : chaque fiche reçoit un point par mot de la
// question qu’elle contient, deux s’il figure dans son nom. Rend les meilleures.
// Une relance (« Et il marche avec les cartouches à percer ? ») ne nomme pas le
// produit : le dernier échange de la conversation, passé en contexte, compte
// aussi, pour moitié (C20-L07). Les messages plus anciens n’entrent pas.
export function chercherProduits(boutique: string, question: string, nombre = 5, contexte = ""): Produit[] {
  const recherches = [...new Set(mots(question))];
  const duContexte = [...new Set(mots(contexte))];
  const points = (mot: string, dansLeNom: Set<string>, dansLaFiche: Set<string>) => (dansLeNom.has(mot) ? 2 : dansLaFiche.has(mot) ? 1 : 0);
  return indexer(boutique)
    .map(({ produit, dansLeNom, dansLaFiche }) => {
      const score =
        recherches.reduce((total, mot) => total + points(mot, dansLeNom, dansLaFiche), 0) +
        duContexte.reduce((total, mot) => total + points(mot, dansLeNom, dansLaFiche) / 2, 0);
      return { produit, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, nombre)
    .map(({ produit }) => produit);
}

// Le contexte d’une recherche : le dernier échange de la conversation, la
// question du client et la réponse d’Iris qui précèdent la nouvelle question
export const dernierEchange = (precedents: { content: string }[]): string =>
  precedents
    .slice(-2)
    .map(({ content }) => content)
    .join("\n");

// Une fiche en bloc search_result : sa source (l’adresse de la fiche), son
// titre, et son texte en blocs, le plus petit passage que Claude puisse citer
export function blocResultat(produit: Produit): Anthropic.SearchResultBlockParam {
  return {
    type: "search_result",
    source: `https://bivouac-boreal.example/produits/${produit.ref}`,
    title: produit.nom,
    content: lignesProduit(produit).map((ligne) => ({ type: "text", text: ligne })),
    citations: { enabled: true },
  };
}

// Les fiches trouvées passent dans le dernier message, avant la question
export function avecResultats(
  produits: Produit[],
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  const question = messages.at(-1);
  if (produits.length === 0 || !question) return messages;
  return [...messages.slice(0, -1), ajouterEnTete(produits.map(blocResultat), question)];
}
