import { createReadStream, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { listerBoutiques } from "./prompt.ts";
import { creerClient } from "./client.ts";

// Les identifiants des documents téléversés, par boutique puis par fichier.
// Un identifiant ne vaut que dans le workspace de la clé qui a téléversé le
// fichier : ce fichier reste local, ignoré par Git. npm run televerser le crée.
const FICHIER_IDS = "fichiers.local.json";
type Identifiants = Record<string, Record<string, string>>;

// Les documents de chaque boutique, rangés dans boutiques/<slug>/
const DOCUMENTS = ["politique-de-retour.pdf", "cgv.md"];

const lireIdentifiants = (): Identifiants =>
  existsSync(FICHIER_IDS) ? JSON.parse(readFileSync(FICHIER_IDS, "utf8")) : {};

// L’identifiant d’un document de la boutique, s’il a été téléversé
export function idFichier(boutique: string, fichier: string): string | undefined {
  return lireIdentifiants()[boutique]?.[fichier];
}

const anthropic = creerClient();

// Téléverse les documents de chaque boutique, une fois pour toutes
export async function televerserDocuments(): Promise<{ boutique: string; fichier: Anthropic.FileMetadata }[]> {
  const identifiants: Identifiants = {};
  const televerses = [];
  for (const boutique of listerBoutiques()) {
    const ids: Record<string, string> = {};
    for (const fichier of DOCUMENTS) {
      // Le fichier part avec son nom ; l’API en déduit son type (PDF, texte brut)
      const fichierTeleverse = await anthropic.files.upload({ file: createReadStream(`boutiques/${boutique}/${fichier}`) });
      ids[fichier] = fichierTeleverse.id;
      televerses.push({ boutique, fichier: fichierTeleverse });
    }
    identifiants[boutique] = ids;
  }
  writeFileSync(FICHIER_IDS, `${JSON.stringify(identifiants, null, 2)}\n`);
  return televerses;
}

// Supprime du workspace les documents téléversés, puis la liste locale
export async function supprimerDocuments(): Promise<string[]> {
  const ids = Object.values(lireIdentifiants()).flatMap((parFichier) => Object.values(parFichier));
  for (const id of ids) await anthropic.files.delete(id);
  rmSync(FICHIER_IDS, { force: true });
  return ids;
}
