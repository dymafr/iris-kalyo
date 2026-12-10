import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Le registre des réclamations ouvertes par le back-office : une ligne par
// dossier, avec sa session. Il survit à un redémarrage du serveur : c’est lui
// qui dit quelles sessions reprendre. La base reste dans donnees/, que
// .gitignore exclut du dépôt.

export type Statut = "en_cours" | "terminee" | "au_plafond" | "erreur";

export interface Ouverte {
  dossier: string;
  session: string;
  statut: Statut;
  // Ce qu’il faudra fermer à la fin : le coffre et les fichiers téléversés
  coffre: string | null;
  fichiers: string[];
  ouverte_le: string;
  // Le conseiller a validé la décision : la fiche est entrée dans la mémoire
  validee_le: string | null;
}

export function ouvrirRegistre(chemin = "donnees/iris.sqlite") {
  mkdirSync(dirname(chemin), { recursive: true });
  const base = new DatabaseSync(chemin);
  base.exec(`
    CREATE TABLE IF NOT EXISTS reclamations (
      dossier TEXT PRIMARY KEY,
      session TEXT NOT NULL,
      statut TEXT NOT NULL,
      coffre TEXT,
      fichiers TEXT NOT NULL,
      ouverte_le TEXT NOT NULL DEFAULT (datetime('now')),
      validee_le TEXT
    );
    CREATE TABLE IF NOT EXISTS webhooks (
      evenement TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      recu_le TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  const lire = (ligne: Record<string, unknown> | undefined): Ouverte | undefined =>
    ligne ? ({ ...ligne, fichiers: JSON.parse(String(ligne.fichiers)) } as Ouverte) : undefined;

  return {
    lire: (dossier: string) => lire(base.prepare("SELECT * FROM reclamations WHERE dossier = ?").get(dossier)),
    lister: () => base.prepare("SELECT * FROM reclamations ORDER BY ouverte_le").all().map((ligne) => lire(ligne) as Ouverte),
    ouvrir: ({ dossier, session, coffre, fichiers }: Pick<Ouverte, "dossier" | "session" | "coffre" | "fichiers">) =>
      void base
        .prepare("INSERT INTO reclamations (dossier, session, statut, coffre, fichiers) VALUES (?, ?, 'en_cours', ?, ?)")
        .run(dossier, session, coffre, JSON.stringify(fichiers)),
    changerStatut: (dossier: string, statut: Statut) => void base.prepare("UPDATE reclamations SET statut = ? WHERE dossier = ?").run(statut, dossier),
    valider: (dossier: string) => void base.prepare("UPDATE reclamations SET validee_le = datetime('now') WHERE dossier = ?").run(dossier),
    // Un événement de webhook reçu : vrai la première fois, faux pour une
    // nouvelle livraison du même événement (même event.id)
    noterWebhook: (evenement: string, type: string) =>
      base.prepare("INSERT OR IGNORE INTO webhooks (evenement, type) VALUES (?, ?)").run(evenement, type).changes === 1,
  };
}

export type Registre = ReturnType<typeof ouvrirRegistre>;
