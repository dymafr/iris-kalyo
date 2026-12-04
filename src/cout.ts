import type Anthropic from "@anthropic-ai/sdk";

// Prix en dollars par million de jetons, relevés le 04/12/2026 sur la page
// Pricing de la documentation : https://platform.claude.com/docs/en/about-claude/pricing
// Le cache : une écriture coûte plus qu’une lecture normale (selon sa durée de
// vie, 5 minutes ou 1 heure), une relecture beaucoup moins.
const PRIX: Record<string, { entree: number; ecriture5m: number; ecriture1h: number; lecture: number; sortie: number }> =
  {
    "claude-fable-5-2": { entree: 8, ecriture5m: 10, ecriture1h: 16, lecture: 0.2, sortie: 40 },
    "claude-opus-5-5": { entree: 4, ecriture5m: 5, ecriture1h: 8, lecture: 0.2, sortie: 20 },
    "claude-sonnet-5-5": { entree: 2, ecriture5m: 2.5, ecriture1h: 4, lecture: 0.1, sortie: 10 },
    // Jusqu’à 100 000 jetons en entrée par requête, cache compris (cinq fois plus au-delà)
    "claude-haiku-5-5": { entree: 0.1, ecriture5m: 0.125, ecriture1h: 0.2, lecture: 0.01, sortie: 0.5 },
  };

// Les compteurs de jetons d’une réponse ; ceux du cache sont absents des
// jetons comptés avant l’envoi
type Compteurs = Pick<Anthropic.Usage, "input_tokens" | "output_tokens"> &
  Partial<Pick<Anthropic.Usage, "cache_creation_input_tokens" | "cache_read_input_tokens" | "cache_creation">>;

// Coût d’une requête en dollars. La réflexion du modèle est comptée dans
// output_tokens, et facturée comme de la sortie. input_tokens ne compte que
// les jetons lus hors du cache : ceux du cache ont leurs propres compteurs.
export function calculerCout(modele: string, usage: Compteurs): number {
  const prix = PRIX[modele];
  if (!prix) {
    throw new Error(`Prix inconnu pour le modèle ${modele}`);
  }
  // Les jetons écrits dans le cache, selon la durée de vie de leur entrée
  const ecriture1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const ecriture5m = (usage.cache_creation_input_tokens ?? 0) - ecriture1h;
  return (
    (usage.input_tokens * prix.entree +
      ecriture5m * prix.ecriture5m +
      ecriture1h * prix.ecriture1h +
      (usage.cache_read_input_tokens ?? 0) * prix.lecture +
      usage.output_tokens * prix.sortie) /
    1_000_000
  );
}
