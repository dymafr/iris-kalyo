import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Un dossier de réclamation, tel que Kalyo le reçoit quand un client le dépose
// depuis son espace client : la boutique et le client viennent de son compte ;
// le message et les pièces jointes, de ce qu’il a écrit et envoyé
export interface Dossier {
  boutique: string;
  client: string;
  commande: string;
  deposeLe: string;
  message: string;
  // Les photos et la facture, en chemins depuis la racine du projet
  pieces: string[];
  // La décision qu’un conseiller prendrait, pour juger le rapport de l’agent :
  // elle ne part jamais avec le dossier
  attendu: string;
}

// Un fichier par dossier, nommé d’après la commande : reclamations/KS-104950.json
const DOSSIERS = "reclamations";

export function listerDossiers(): string[] {
  return readdirSync(DOSSIERS)
    .filter((fichier) => fichier.endsWith(".json"))
    .map((fichier) => fichier.slice(0, -".json".length))
    .sort();
}

export function chargerDossier(commande: string): Dossier {
  if (!listerDossiers().includes(commande)) {
    throw new Error(`Aucun dossier pour ${commande} : ${listerDossiers().join(", ")}`);
  }
  return JSON.parse(readFileSync(join(DOSSIERS, `${commande}.json`), "utf8")) as Dossier;
}
