import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Les remboursements accordés par un conseiller, enregistrés par l’outil
// rembourser : un par dossier, jamais deux. Ils vivent dans la base de Kalyo
// (donnees/, exclue du dépôt), pas dans kalyo-shop/base/, que le serveur MCP
// lit tel quel. Atelier Lumen les exécute ensuite par son moyen de paiement.

export interface Remboursement {
  dossier: string;
  commande: string;
  // En centimes
  montant: number;
  articles: string[];
  frais_de_livraison: boolean;
  motif: string;
  // L’appel de l’agent qui l’a demandé
  appel: string;
  enregistre_le: string;
}

export function ouvrirRemboursements(chemin = "donnees/iris.sqlite") {
  mkdirSync(dirname(chemin), { recursive: true });
  const base = new DatabaseSync(chemin);
  base.exec(`
    CREATE TABLE IF NOT EXISTS remboursements (
      dossier TEXT PRIMARY KEY,
      commande TEXT NOT NULL,
      montant INTEGER NOT NULL,
      articles TEXT NOT NULL,
      frais_de_livraison INTEGER NOT NULL,
      motif TEXT NOT NULL,
      appel TEXT NOT NULL,
      enregistre_le TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  return {
    lire(dossier: string): Remboursement | undefined {
      const ligne = base.prepare("SELECT * FROM remboursements WHERE dossier = ?").get(dossier);
      return ligne ? ({ ...ligne, articles: JSON.parse(String(ligne.articles)), frais_de_livraison: Boolean(ligne.frais_de_livraison) } as Remboursement) : undefined;
    },
    // Enregistre un remboursement ; rend false si le dossier en a déjà un
    enregistrer({ dossier, commande, montant, articles, frais_de_livraison, motif, appel }: Omit<Remboursement, "enregistre_le">): boolean {
      const { changes } = base
        .prepare(
          `INSERT INTO remboursements (dossier, commande, montant, articles, frais_de_livraison, motif, appel)
           VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (dossier) DO NOTHING`,
        )
        .run(dossier, commande, montant, JSON.stringify(articles), frais_de_livraison ? 1 : 0, motif, appel);
      return Number(changes) === 1;
    },
  };
}

export type Remboursements = ReturnType<typeof ouvrirRemboursements>;
