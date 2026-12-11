import type Anthropic from "@anthropic-ai/sdk";
import { base } from "./conversations.ts";
import { calculerCout } from "./cout.ts";

// Le journal des coûts d’Iris, dans la base des conversations : une ligne par
// poste de dépense d’un message de client. La Console donne la dépense de
// l’organisation par jour, par modèle, par espace ou par clé ; elle ne sait pas
// ce qu’est une conversation ou une boutique. Ce journal, si : il range chaque
// requête sous la boutique et la conversation qui l’ont causée.
//
// Les postes :
//   - tri : le tri du message par Claude Haiku 5.5 ;
//   - reponse : la réponse rédigée, tous ses tours (chaque appel d’outil relance
//     une requête) ;
//   - compaction : la requête qui résume le début d’une conversation trop longue.
// Les réclamations, instruites par l’agent géré, ont leur coût dans leur
// session : npm run couts le relit chez Anthropic (src/couts-reclamations.ts).

export type Poste = "tri" | "reponse" | "compaction";

base.exec(`
  CREATE TABLE IF NOT EXISTS couts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quand TEXT NOT NULL DEFAULT (datetime('now')),
    boutique TEXT NOT NULL,
    client TEXT NOT NULL,
    poste TEXT NOT NULL,
    modele TEXT NOT NULL,
    requetes INTEGER NOT NULL,
    entree INTEGER NOT NULL,
    ecriture INTEGER NOT NULL,
    lecture INTEGER NOT NULL,
    sortie INTEGER NOT NULL,
    cout REAL NOT NULL
  );
  CREATE INDEX IF NOT EXISTS couts_par_conversation ON couts (boutique, client);
`);

// Les compteurs d’une réponse de l’API, tels que les rend usage
type Usage = Anthropic.Usage | Anthropic.Beta.BetaUsage;

export interface Depense {
  boutique: string;
  client: string;
  poste: Poste;
  modele: string;
  // Une réponse en plusieurs tours : l’usage de chaque requête
  usages: Usage[];
  // Un coût déjà calculé (la compaction le donne), à la place des usages
  cout?: number;
}

// Inscrit une dépense : les jetons de chaque type, additionnés sur toutes ses
// requêtes, et le coût, au prix de chaque requête
export function enregistrerCout({ boutique, client, poste, modele, usages, cout }: Depense): number {
  const somme = (lire: (usage: Usage) => number | null | undefined) =>
    usages.reduce((total, usage) => total + (lire(usage) ?? 0), 0);
  const total = cout ?? usages.reduce((total, usage) => total + calculerCout(modele, usage), 0);
  base
    .prepare(
      `INSERT INTO couts (boutique, client, poste, modele, requetes, entree, ecriture, lecture, sortie, cout)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      boutique,
      client,
      poste,
      modele,
      usages.length,
      somme((usage) => usage.input_tokens),
      somme((usage) => usage.cache_creation_input_tokens),
      somme((usage) => usage.cache_read_input_tokens),
      somme((usage) => usage.output_tokens),
      total,
    );
  return total;
}

export interface LigneCout {
  boutique: string;
  client: string;
  poste: Poste;
  modele: string;
  requetes: number;
  entree: number;
  ecriture: number;
  lecture: number;
  sortie: number;
  cout: number;
  quand: string;
}

// Les dépenses inscrites depuis une date (AAAA-MM-JJ, en UTC), toutes sinon
export function lireCouts(depuis?: string): LigneCout[] {
  return base
    .prepare(`SELECT * FROM couts WHERE quand >= ? ORDER BY id`)
    .all(depuis ?? "0000-00-00") as unknown as LigneCout[];
}

// Une conversation : un client dans une boutique, et ce qu’elle a coûté
export interface CoutConversation {
  boutique: string;
  client: string;
  messages: number; // les messages du client, comptés par leurs tris
  cout: number;
  parPoste: Partial<Record<Poste, number>>;
}

export function parConversation(lignes: LigneCout[]): CoutConversation[] {
  const conversations = new Map<string, CoutConversation>();
  for (const ligne of lignes) {
    const cle = `${ligne.boutique}/${ligne.client}`;
    const conversation = conversations.get(cle) ?? { boutique: ligne.boutique, client: ligne.client, messages: 0, cout: 0, parPoste: {} };
    conversation.cout += ligne.cout;
    conversation.parPoste[ligne.poste] = (conversation.parPoste[ligne.poste] ?? 0) + ligne.cout;
    if (ligne.poste === "tri") conversation.messages += 1;
    conversations.set(cle, conversation);
  }
  return [...conversations.values()].sort((a, b) => b.cout - a.cout);
}

// La médiane plutôt que la seule moyenne : une conversation qui enchaîne les
// outils coûte dix fois les autres, et tire la moyenne vers le haut
export function mediane(valeurs: number[]): number {
  if (valeurs.length === 0) return 0;
  const triees = [...valeurs].sort((a, b) => a - b);
  const milieu = Math.floor(triees.length / 2);
  const haut = triees[milieu] ?? 0;
  return triees.length % 2 ? haut : ((triees[milieu - 1] ?? 0) + haut) / 2;
}

// Une boutique : ses conversations, leur coût total, moyen et médian, et la
// part de chaque poste
export interface CoutBoutique {
  boutique: string;
  conversations: number;
  messages: number;
  cout: number;
  moyenne: number;
  mediane: number;
  plusChere: CoutConversation;
  parPoste: Partial<Record<Poste, number>>;
}

export function parBoutique(conversations: CoutConversation[]): CoutBoutique[] {
  const boutiques = new Map<string, CoutConversation[]>();
  for (const conversation of conversations) {
    boutiques.set(conversation.boutique, [...(boutiques.get(conversation.boutique) ?? []), conversation]);
  }
  return [...boutiques.entries()]
    .map(([boutique, liste]): CoutBoutique => {
      const cout = liste.reduce((total, conversation) => total + conversation.cout, 0);
      const parPoste: Partial<Record<Poste, number>> = {};
      for (const conversation of liste) {
        for (const [poste, montant] of Object.entries(conversation.parPoste) as [Poste, number][]) {
          parPoste[poste] = (parPoste[poste] ?? 0) + montant;
        }
      }
      return {
        boutique,
        conversations: liste.length,
        messages: liste.reduce((total, conversation) => total + conversation.messages, 0),
        cout,
        moyenne: cout / liste.length,
        mediane: mediane(liste.map((conversation) => conversation.cout)),
        // La liste suit l’ordre de parConversation : la plus chère d’abord
        plusChere: liste[0] as CoutConversation,
        parPoste,
      };
    })
    .sort((a, b) => b.cout - a.cout);
}
