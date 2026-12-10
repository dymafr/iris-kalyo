import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Un dossier de réclamation, tel que Kalyo le reçoit quand un client le dépose
// depuis son espace client : la boutique et le client viennent de son compte ;
// le message et les pièces jointes, de ce qu’il a écrit et envoyé
export interface Dossier {
  // Le nom du fichier du dossier : la commande, suivie d’un numéro quand le
  // client revient sur la même commande (KS-104950-2)
  id: string;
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

// Un fichier par dossier, nommé d’après la commande : reclamations/KS-104950.json,
// puis reclamations/KS-104950-2.json si le client revient sur la même commande
const DOSSIERS = "reclamations";

export function listerDossiers(): string[] {
  return readdirSync(DOSSIERS)
    .filter((fichier) => fichier.endsWith(".json"))
    .map((fichier) => fichier.slice(0, -".json".length))
    .sort();
}

export function chargerDossier(id: string): Dossier {
  if (!listerDossiers().includes(id)) {
    throw new Error(`Aucun dossier ${id} : ${listerDossiers().join(", ")}`);
  }
  const lu = JSON.parse(readFileSync(join(DOSSIERS, `${id}.json`), "utf8")) as Omit<Dossier, "id">;
  return { id, ...lu };
}
