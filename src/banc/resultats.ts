import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Indicateur } from "./criteres.ts";

// Les résultats du banc : un fichier JSON par passage, dans banc/resultats/
// (ignoré par Git). Conversations et réclamations partagent la même forme :
// une configuration, un résultat par cas, des indicateurs. comparer lit l’un
// comme l’autre.
export const DOSSIER_RESULTATS = "banc/resultats";

export interface ResultatDeCas {
  id: string;
  conforme: boolean;
  ecarts: string[];
  gravite?: "grave" | "gene" | null;
  cout: number; // en dollars
  duree: number; // en ms
}

export interface Resultat<Cas extends ResultatDeCas = ResultatDeCas> {
  type: "conversations" | "reclamations";
  etiquette: string;
  // Ce qui a produit ce passage : modèles, prompt, jeu, date, commit
  configuration: Record<string, string | number | boolean | null>;
  cas: Cas[];
  // Les indicateurs comparés aux seuils (null : pas mesuré dans ce passage)
  indicateurs: Partial<Record<Indicateur, number | null>>;
  // Les autres mesures, affichées sans seuil
  mesures: Record<string, number>;
}

// L’empreinte courte d’un fichier : deux passages avec le même prompt ont la
// même, quel que soit son chemin
export const empreinte = (fichier: string) => createHash("sha256").update(readFileSync(fichier)).digest("hex").slice(0, 12);

// Le commit du code mesuré, s’il y en a un
export function commitCourant(): string | null {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

// La date et l’heure à Paris, pour le nom du fichier : 2026-12-10T14-05
export function horodatage(date = new Date()): string {
  return date.toLocaleString("sv-SE", { timeZone: "Europe/Paris" }).slice(0, 16).replace(" ", "T").replace(":", "-");
}

export function ecrireResultat(resultat: Resultat, dossier = DOSSIER_RESULTATS): string {
  mkdirSync(dossier, { recursive: true });
  const chemin = join(dossier, `${horodatage()}-${resultat.etiquette}.json`);
  writeFileSync(chemin, `${JSON.stringify(resultat, null, 2)}\n`);
  return chemin;
}

// Un résultat, par son chemin ou par son étiquette : le plus récent des
// fichiers de banc/resultats/ qui la portent
export function lireResultat(cheminOuEtiquette: string, dossier = DOSSIER_RESULTATS): Resultat {
  let chemin = cheminOuEtiquette;
  if (!existsSync(chemin)) {
    const fichiers = existsSync(dossier)
      ? readdirSync(dossier)
          .filter((fichier) => /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-/.test(fichier) && fichier.slice(17, -5) === basename(cheminOuEtiquette, ".json"))
          .sort()
      : [];
    const dernier = fichiers.at(-1);
    if (!dernier) throw new Error(`Aucun résultat « ${cheminOuEtiquette} » : ni un fichier, ni une étiquette de ${dossier}/`);
    chemin = join(dossier, dernier);
  }
  return JSON.parse(readFileSync(chemin, "utf8")) as Resultat;
}

// Exécute fn sur chaque élément, paralleles à la fois au plus ; les résultats
// gardent l’ordre des éléments
export async function enParallele<T, R>(elements: T[], paralleles: number, fn: (element: T, rang: number) => Promise<R>): Promise<R[]> {
  const resultats: R[] = new Array(elements.length);
  let suivant = 0;
  const travailleur = async () => {
    while (suivant < elements.length) {
      const rang = suivant++;
      resultats[rang] = await fn(elements[rang] as T, rang);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(paralleles, elements.length)) }, travailleur));
  return resultats;
}

// Une durée en clair : 850 ms, 2,4 s
export const enSecondes = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1).replace(".", ",")} s`);
// Un coût en dollars, au dix-millième près
export const enDollars = (dollars: number) => `${dollars.toFixed(4).replace(".", ",")} $`;
