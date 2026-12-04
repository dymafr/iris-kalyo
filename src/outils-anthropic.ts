import type Anthropic from "@anthropic-ai/sdk";

// Les outils serveur d’Anthropic : l’API les exécute elle-même, pendant la
// requête. Le code les déclare dans tools, sans rien exécuter ni renvoyer de
// tool_result : la réponse contient l’appel (server_tool_use), puis son
// résultat, sauf quand l’appel part avec des outils d’Iris : le résultat ouvre
// alors la réponse suivante. Chaque type est daté : sa version.

// La recherche web, version de base : les résultats arrivent tels quels dans le
// contexte, et Claude les cite toujours. Elle coûte 10 $ les 1 000
// recherches, plus ses résultats, lus comme des jetons en entrée.
export const RECHERCHE_WEB: Anthropic.Beta.BetaWebSearchTool20250305 = {
  type: "web_search_20250305",
  name: "web_search",
  // Deux recherches au plus par réponse : une recherche ratée compte aussi
  max_uses: 2,
  // Les seuls sites où chercher : les sites publics d’information sur les droits
  // des consommateurs. Les sous-domaines sont compris.
  allowed_domains: ["service-public.gouv.fr", "economie.gouv.fr"],
  // Des résultats pour un client en France
  user_location: { type: "approximate", country: "FR", timezone: "Europe/Paris" },
};

// Ce qu’un outil d’Anthropic a rapporté, en quelques lignes, pour le terminal.
// Une erreur arrive dans le bloc de résultat lui-même, avec son code.
export function decrireResultat(bloc: Anthropic.Beta.BetaContentBlock | undefined): string[] {
  if (!bloc) return ["(pas de résultat dans cette réponse)"];
  if (bloc.type === "web_search_tool_result") {
    if (!Array.isArray(bloc.content)) return [`erreur : ${bloc.content.error_code}`];
    return [
      `${bloc.content.length} résultat(s) :`,
      ...bloc.content.map((resultat) => `  ${resultat.title} (${resultat.url})${resultat.page_age ? `, ${resultat.page_age}` : ""}`),
    ];
  }
  return [bloc.type];
}
