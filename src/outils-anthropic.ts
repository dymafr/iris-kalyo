import type Anthropic from "@anthropic-ai/sdk";

// Les outils serveur d’Anthropic : l’API les exécute elle-même, pendant la
// requête. Le code les déclare dans tools, sans rien exécuter ni renvoyer de
// tool_result : la réponse contient l’appel (server_tool_use), puis son
// résultat, sauf quand l’appel part avec des outils d’Iris : le résultat ouvre
// alors la réponse suivante. Chaque type est daté : sa version.

// La recherche web, dernière version. Une recherche coûte 10 $ les 1 000, plus
// ses résultats lus comme des jetons en entrée.
export const RECHERCHE_WEB: Anthropic.Beta.BetaWebSearchTool20260318 = {
  type: "web_search_20260318",
  name: "web_search",
  // Appelée par Claude lui-même, sans filtrage dynamique. Par défaut, Claude la
  // lance depuis un programme Python qui trie les résultats : il lit alors la
  // sortie du programme, et ne cite plus les pages. Iris répond sur les droits
  // des clients : elle doit leur montrer la page d’où vient ce qu’elle dit.
  allowed_callers: ["direct"],
  // Deux recherches au plus par réponse : une recherche ratée compte aussi
  max_uses: 2,
  // Les seuls sites où chercher : les sites publics d’information sur les droits
  // des consommateurs. Les sous-domaines sont compris.
  allowed_domains: ["service-public.gouv.fr", "economie.gouv.fr"],
  // Des résultats pour un client en France
  user_location: { type: "approximate", country: "FR", timezone: "Europe/Paris" },
};

// L’entrée d’un appel aux outils d’Anthropic, lisible dans le terminal : le
// programme Python, ligne par ligne, ou l’entrée en JSON
export function decrireEntree(appel: Anthropic.Beta.BetaServerToolUseBlock): string[] {
  const { code } = appel.input as { code?: string };
  if (appel.name === "code_execution" && code !== undefined) {
    return ["(programme Python) :", ...code.trimEnd().split("\n").map((ligne) => `  ${ligne}`)];
  }
  return [JSON.stringify(appel.input)];
}

// Ce qu’un programme a affiché : sa sortie, puis la fin de ses erreurs
function sortie(code_retour: number, stdout: string, stderr: string): string[] {
  return [
    `code retour ${code_retour}`,
    ...(stdout.trim() ? stdout.trimEnd().split("\n").map((ligne) => `  > ${ligne}`) : []),
    ...(stderr.trim() ? stderr.trimEnd().split("\n").slice(-3).map((ligne) => `  ! ${ligne}`) : []),
  ];
}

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
  if (bloc.type === "code_execution_tool_result") {
    if (bloc.content.type === "code_execution_tool_result_error") return [`erreur : ${bloc.content.error_code}`];
    const { return_code, stderr } = bloc.content;
    // Un programme qui a appelé web_search rend sa sortie chiffrée : Claude la
    // lit, le code n’en voit rien
    if (bloc.content.type === "encrypted_code_execution_result") {
      return [...sortie(return_code, "", stderr), "  (sortie chiffrée : le programme a appelé une recherche web)"];
    }
    return sortie(return_code, bloc.content.stdout, stderr);
  }
  return [bloc.type];
}
