import type Anthropic from "@anthropic-ai/sdk";
import { base } from "./conversations.ts";
import { prixDe } from "./cout.ts";

// Le diagnostic du cache de chaque réponse d’Iris. Le cache ne sert que si le
// début de la requête est identique, octet pour octet, à une requête récente.
// usage dit combien de jetons ont été lus dans le cache, pas pourquoi les
// autres ne l’ont pas été. Avec diagnostics.previous_message_id, l’API compare
// la requête à celle qui a produit la réponse indiquée, et dit où elles ont
// commencé à différer : le modèle, le prompt système, les outils ou les
// messages (cache_miss_reason), et combien de jetons le cache aurait pu fournir
// (cache_missed_input_tokens).
//
// La comparaison porte sur la forme des deux requêtes, que le cache ait servi
// ou non : on la lit avec usage.cache_read_input_tokens.
//   - pas de raison, beaucoup de lecture : le cache a servi ;
//   - pas de raison, pas de lecture : les requêtes concordent, mais le cache
//     avait expiré (ou le préfixe est trop court pour être mis en cache) ;
//   - une raison *_changed : la requête a changé à cet endroit ; on corrige.

base.exec(`
  CREATE TABLE IF NOT EXISTS caches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quand TEXT NOT NULL DEFAULT (datetime('now')),
    boutique TEXT NOT NULL,
    client TEXT NOT NULL,
    message TEXT NOT NULL,
    raison TEXT,
    manques INTEGER NOT NULL,
    lus INTEGER NOT NULL,
    ecrits INTEGER NOT NULL,
    hors_cache INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS caches_par_conversation ON caches (boutique, client);
`);

// La réponse précédente de cette conversation, si elle existe : le point de
// comparaison de la prochaine requête (diagnostics.previous_message_id). Pour
// la première réponse d’une conversation, null : la requête s’inscrit, sans
// rien à comparer. Les empreintes que l’API garde pour la
// comparaison expirent vite : une réponse ancienne donne
// previous_message_not_found, ce qui ne dit pas que la requête a changé.
export function reponsePrecedente(boutique: string, client: string): string | null {
  const ligne = base
    .prepare(`SELECT message FROM caches WHERE boutique = ? AND client = ? ORDER BY id DESC LIMIT 1`)
    .get(boutique, client) as { message: string } | undefined;
  return ligne?.message ?? null;
}

// La raison lue dans une réponse : celle du premier tour seulement. Les tours
// suivants d’une même réponse repartent du tour d’avant en ajoutant des
// messages : c’est la première requête qui dit si l’historique a changé.
// cache_miss_reason null : la comparaison n’était pas finie quand la réponse
// est partie ; on n’en tire rien.
export function raisonDe(message: Anthropic.Beta.BetaMessage) {
  const enAttente = message.diagnostics !== null && message.diagnostics?.cache_miss_reason === null;
  const raison = message.diagnostics?.cache_miss_reason;
  if (!raison) return { raison: null, manques: 0, enAttente };
  const manques = "cache_missed_input_tokens" in raison ? raison.cache_missed_input_tokens : 0;
  return { raison: raison.type, manques, enAttente };
}

// Inscrit le diagnostic d’une réponse, avec l’identifiant de son dernier tour :
// c’est lui que la réponse suivante citera
export function enregistrerDiagnostic(boutique: string, client: string, tours: Anthropic.Beta.BetaMessage[]) {
  const [premier] = tours;
  const dernier = tours.at(-1);
  if (!premier || !dernier) return;
  const { raison, manques } = raisonDe(premier);
  const { usage } = premier;
  base
    .prepare(
      `INSERT INTO caches (boutique, client, message, raison, manques, lus, ecrits, hors_cache)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      boutique,
      client,
      dernier.id,
      raison,
      manques,
      usage.cache_read_input_tokens ?? 0,
      usage.cache_creation_input_tokens ?? 0,
      usage.input_tokens,
    );
}

export interface LigneCache {
  boutique: string;
  client: string;
  raison: string | null;
  manques: number;
  lus: number;
  ecrits: number;
  hors_cache: number;
  quand: string;
}

export function lireDiagnostics(depuis?: string): LigneCache[] {
  return base
    .prepare(`SELECT * FROM caches WHERE quand >= ? ORDER BY id`)
    .all(depuis ?? "0000-00-00") as unknown as LigneCache[];
}

// Le bilan : par raison, le nombre de réponses et les jetons que le cache
// aurait pu fournir. Le surcoût estimé par le diagnostic est l’écart entre
// l’écriture dans le cache (que ces jetons ont payée, au prix d’une heure, le
// plus cher) et la lecture qu’ils auraient coûté. Le surcoût d’après usage fait
// le même calcul sur les jetons réellement écrits au premier tour de ces
// réponses : le diagnostic ne compte que ce que le cache aurait pu fournir, et
// l’écriture comprend aussi la suite du prompt.
export function analyserCache(lignes: LigneCache[], modele: string) {
  const tarif = prixDe(modele);
  const parRaison = new Map<string, { reponses: number; manques: number }>();
  let lus = 0;
  let entree = 0;
  let ecritsSurManque = 0;
  for (const ligne of lignes) {
    const raison = ligne.raison ?? (ligne.lus > 0 ? "aucune (le cache a servi)" : "aucune (rien à lire)");
    const total = parRaison.get(raison) ?? { reponses: 0, manques: 0 };
    total.reponses += 1;
    total.manques += ligne.manques;
    parRaison.set(raison, total);
    lus += ligne.lus;
    entree += ligne.lus + ligne.ecrits + ligne.hors_cache;
    if (ligne.manques > 0) ecritsSurManque += ligne.ecrits;
  }
  const manques = [...parRaison.values()].reduce((somme, { manques }) => somme + manques, 0);
  return {
    reponses: lignes.length,
    parRaison: [...parRaison.entries()].sort((a, b) => b[1].reponses - a[1].reponses),
    partLue: entree ? lus / entree : 0,
    manques,
    surcout: (manques * (tarif.ecriture1h - tarif.lecture)) / 1_000_000,
    surcoutUsage: (ecritsSurManque * (tarif.ecriture1h - tarif.lecture)) / 1_000_000,
  };
}
