import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

// Un dossier de réclamation, tel que Kalyo le reçoit quand un client le dépose
// depuis son espace client, ou quand le chat de la boutique l’ouvre pour lui :
// la boutique et le client viennent de son compte ; le message et les pièces
// jointes, de ce qu’il a écrit et envoyé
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
  // elle ne part jamais avec le dossier (vide pour un dossier venu du chat)
  attendu: string;
  // Le chat l’a ouvert ; sinon, le client l’a déposé depuis son espace client
  origine?: "chat";
}

// Un fichier par dossier, nommé d’après la commande : reclamations/KS-104950.json,
// puis reclamations/KS-104950-2.json si le client revient sur la même commande.
// Ceux que le chat ouvre vont dans donnees/reclamations/, exclu du dépôt :
// ce sont les messages et les photos des clients
const DOSSIERS = "reclamations";
export const dossiersOuverts = () => process.env.RECLAMATIONS_OUVERTES ?? join("donnees", "reclamations");

const fichiers = (dossier: string) =>
  existsSync(dossier) ? readdirSync(dossier).filter((fichier) => fichier.endsWith(".json")).map((fichier) => fichier.slice(0, -".json".length)) : [];

export function listerDossiers(): string[] {
  return [...fichiers(DOSSIERS), ...fichiers(dossiersOuverts())].sort();
}

export function chargerDossier(id: string): Dossier {
  if (!listerDossiers().includes(id)) {
    throw new Error(`Aucun dossier ${id} : ${listerDossiers().join(", ")}`);
  }
  const dossier = fichiers(DOSSIERS).includes(id) ? DOSSIERS : dossiersOuverts();
  const lu = JSON.parse(readFileSync(join(dossier, `${id}.json`), "utf8")) as Omit<Dossier, "id">;
  return { id, ...lu };
}

// Une pièce jointe envoyée dans le chat : son nom et son contenu
export interface PieceJointe {
  nom: string;
  contenu: Buffer;
}

// Enregistre un dossier que le chat ouvre, avec ses pièces jointes, sous le
// premier identifiant libre : la commande, puis la commande suivie d’un numéro
export function enregistrerDossier(dossier: Omit<Dossier, "id" | "pieces">, pieces: PieceJointe[] = [], joindre: string[] = []): Dossier {
  const pris = new Set(listerDossiers());
  let id = dossier.commande;
  for (let numero = 2; pris.has(id); numero += 1) id = `${dossier.commande}-${numero}`;
  const racine = dossiersOuverts();
  const rangement = join(racine, id);
  mkdirSync(rangement, { recursive: true });
  const chemins = pieces.map(({ nom, contenu }) => {
    // Le nom de la pièce vient du navigateur : on n’en garde que le nom de fichier
    const chemin = join(rangement, basename(nom).replace(/[^\w.-]+/g, "-"));
    writeFileSync(chemin, contenu);
    return chemin;
  });
  const complet = { ...dossier, pieces: [...chemins, ...joindre] };
  writeFileSync(join(racine, `${id}.json`), `${JSON.stringify(complet, null, 2)}\n`);
  return { id, ...complet };
}
