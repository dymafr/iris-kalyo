import type Anthropic from "@anthropic-ai/sdk";

// Prix en dollars par million de jetons, relevés le 04/12/2026 sur la page
// Pricing de la documentation : https://platform.claude.com/docs/en/about-claude/pricing
// Le cache : une écriture coûte plus qu’une lecture normale (selon sa durée de
// vie, 5 minutes ou 1 heure), une relecture beaucoup moins.
const PRIX: Record<string, { entree: number; ecriture5m: number; ecriture1h: number; lecture: number; sortie: number }> =
  {
    "claude-fable-5-2": { entree: 8, ecriture5m: 10, ecriture1h: 16, lecture: 0.2, sortie: 40 },
    "claude-opus-5-5": { entree: 4, ecriture5m: 5, ecriture1h: 8, lecture: 0.2, sortie: 20 },
    // Des modèles vers lesquels l’API peut se replier quand un autre refuse
    "claude-opus-5": { entree: 5, ecriture5m: 6.25, ecriture1h: 10, lecture: 0.5, sortie: 25 },
    "claude-opus-4-8": { entree: 5, ecriture5m: 6.25, ecriture1h: 10, lecture: 0.5, sortie: 25 },
    "claude-sonnet-5": { entree: 2, ecriture5m: 2.5, ecriture1h: 4, lecture: 0.2, sortie: 10 },
    "claude-sonnet-5-5": { entree: 2, ecriture5m: 2.5, ecriture1h: 4, lecture: 0.1, sortie: 10 },
    // Jusqu’à 100 000 jetons en entrée par requête, cache compris (cinq fois plus au-delà)
    "claude-haiku-5-5": { entree: 0.1, ecriture5m: 0.125, ecriture1h: 0.2, lecture: 0.01, sortie: 0.5 },
  };

// Une recherche web coûte 10 $ les 1 000, en plus des jetons de ses résultats.
// Une recherche en erreur n’est pas facturée.
const PRIX_RECHERCHE_WEB = 10 / 1000;

// Les compteurs de jetons d’une réponse ; ceux du cache sont absents des
// jetons comptés avant l’envoi
type Compteurs = Pick<Anthropic.Usage, "input_tokens" | "output_tokens"> &
  Partial<Pick<Anthropic.Usage, "cache_creation_input_tokens" | "cache_read_input_tokens" | "cache_creation">> & {
    // Chaque tentative d’une réponse, avec son modèle (bêta)
    iterations?: (Compteurs & { type: string; model?: string | null })[] | null;
    // Les appels aux outils d’Anthropic, comptés par la réponse
    server_tool_use?: { web_search_requests?: number } | null;
    // La vitesse de la réponse : fast (fast mode) coûte le double
    speed?: "standard" | "fast" | null;
  };

// Le fast mode, relevé le 11/12/2026 sur la page Fast mode : le double des
// prix standard, sur chaque jeton, cache compris (ses majorations s’appliquent
// par-dessus). Seuls quelques modèles l’acceptent.
const MODELES_RAPIDES = new Set(["claude-fable-5-2", "claude-mythos-5-2", "claude-opus-5-5", "claude-opus-5"]);

// Les prix d’un modèle, en dollars par million de jetons
export function prixDe(modele: string) {
  const prix = PRIX[modele];
  if (!prix) {
    throw new Error(`Prix inconnu pour le modèle ${modele}`);
  }
  return prix;
}

// Les remises et majorations qui se cumulent au prix des jetons. Une requête
// d’un lot (Message Batches) paie la moitié de chaque jeton, cache compris.
export interface Tarif {
  lot?: boolean;
}

// Coût d’une requête en dollars. La réflexion du modèle est comptée dans
// output_tokens, et facturée comme de la sortie. input_tokens ne compte que
// les jetons lus hors du cache : ceux du cache ont leurs propres compteurs.
export function calculerCout(modele: string, usage: Compteurs, tarif: Tarif = {}): number {
  const recherches = (usage.server_tool_use?.web_search_requests ?? 0) * PRIX_RECHERCHE_WEB;
  // Après un repli, usage.iterations détaille chaque tentative, au prix de son
  // modèle ; l’usage de tête ne compte que la dernière. Une tentative refusée
  // avant toute sortie n’est facturée que pour certaines catégories de refus :
  // la somme est un majorant. Une compaction (bêta) a un usage de tête à zéro :
  // le résumé est compté dans usage.iterations, qui se somment de même.
  if (usage.iterations?.some((tentative) => tentative.type === "fallback_message" || tentative.type === "compaction")) {
    return usage.iterations.reduce(
      (cout, tentative) => cout + calculerCout(tentative.model ?? modele, { ...tentative, iterations: null }, tarif),
      recherches,
    );
  }
  const prix = prixDe(modele);
  // Les jetons écrits dans le cache, selon la durée de vie de leur entrée
  const ecriture1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const ecriture5m = (usage.cache_creation_input_tokens ?? 0) - ecriture1h;
  // Le lot n’accepte pas le fast mode : les deux ne se cumulent jamais
  if (usage.speed === "fast" && !MODELES_RAPIDES.has(modele)) throw new Error(`Pas de fast mode pour le modèle ${modele}`);
  const facteur = tarif.lot ? 0.5 : usage.speed === "fast" ? 2 : 1;
  return (
    ((usage.input_tokens * prix.entree +
      ecriture5m * prix.ecriture5m +
      ecriture1h * prix.ecriture1h +
      (usage.cache_read_input_tokens ?? 0) * prix.lecture +
      usage.output_tokens * prix.sortie) *
      facteur) /
      1_000_000 +
    recherches
  );
}
