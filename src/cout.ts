import type Anthropic from "@anthropic-ai/sdk";

// Prix en dollars par million de jetons, relevés le 01/12/2026 sur la page
// Pricing de la documentation : https://platform.claude.com/docs/en/about-claude/pricing
const PRIX: Record<string, { entree: number; sortie: number }> = {
  "claude-fable-5-2": { entree: 8, sortie: 40 },
  "claude-opus-5-5": { entree: 4, sortie: 20 },
  "claude-sonnet-5-5": { entree: 2, sortie: 10 },
  // Jusqu’à 100 000 jetons en entrée par requête (0,50 $ et 2,50 $ au-delà)
  "claude-haiku-5-5": { entree: 0.1, sortie: 0.5 },
};

// Coût d’une requête en dollars. La réflexion du modèle est comptée dans
// output_tokens, et facturée comme de la sortie. Seuls les deux compteurs de
// jetons servent : on peut aussi chiffrer des jetons comptés avant l’envoi.
export function calculerCout(
  modele: string,
  usage: Pick<Anthropic.Usage, "input_tokens" | "output_tokens">,
): number {
  const prix = PRIX[modele];
  if (!prix) {
    throw new Error(`Prix inconnu pour le modèle ${modele}`);
  }
  return (usage.input_tokens * prix.entree + usage.output_tokens * prix.sortie) / 1_000_000;
}
