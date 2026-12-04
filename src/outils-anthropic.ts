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

// La lecture d’une page web, version de base : l’API télécharge la page,
// en extrait le texte et le met dans le contexte. Pas de frais par lecture :
// elle se paie en jetons, le texte de la page plus une itération du modèle
// qui relit le début de la requête dans le cache.
export const LECTURE_PAGE: Anthropic.Beta.BetaWebFetchTool20250910 = {
  type: "web_fetch_20250910",
  name: "web_fetch",
  // La page du colis, et un second essai si la première lecture échoue
  max_uses: 2,
  // Le seul site lisible : celui du transporteur. Pour web_fetch, seul le
  // domaine compte, pas le chemin.
  allowed_domains: ["dymafr.github.io"],
  // D’où peut venir l’adresse d’une page : seulement d’un résultat de
  // suivre_commande, donc du back-office. Ni du message du client, ni d’une
  // page déjà lue, ni d’une recherche.
  url_sources: {
    user_input: { type: "none" },
    client_tool_results: { type: "only", tools: [{ type: "tool_reference", name: "suivre_commande" }] },
    server_tool_results: { type: "none" },
  },
  // Au-delà, le texte de la page est tronqué : une page de suivi tient dans bien moins
  max_content_tokens: 3000,
  // Comme les documents de la boutique, la page peut être citée au passage près
  citations: { enabled: true },
};

// L’exécution de code, version Bash et fichiers : Claude écrit un programme
// (Python, le plus souvent) et l’exécute dans un conteneur isolé, sans accès à
// internet, chez Anthropic. Le code et ce qu’il affiche reviennent dans la
// réponse : le calcul se relit et se vérifie. Facturée au temps d’exécution
// (5 minutes au moins), au-delà de 1 550 heures offertes par mois.
export const EXECUTION_CODE: Anthropic.Beta.BetaCodeExecutionTool20250825 = {
  type: "code_execution_20250825",
  name: "code_execution",
};

// L’entrée d’un appel aux outils d’Anthropic, lisible dans le terminal : la
// commande lancée, ou le fichier écrit, ligne par ligne
export function decrireEntree(appel: Anthropic.Beta.BetaServerToolUseBlock): string[] {
  const { command, path, file_text } = appel.input as { command?: string; path?: string; file_text?: string };
  if (appel.name === "bash_code_execution") return [`$ ${command}`];
  if (appel.name === "text_editor_code_execution" && file_text !== undefined) {
    return [`${command} ${path} :`, ...file_text.trimEnd().split("\n").map((ligne) => `  ${ligne}`)];
  }
  return [JSON.stringify(appel.input)];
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
  if (bloc.type === "web_fetch_tool_result") {
    if (bloc.content.type === "web_fetch_tool_result_error") return [`erreur : ${bloc.content.error_code}`];
    const { retrieved_at, content: document } = bloc.content;
    // Le texte extrait de la page (une page HTML) ; un PDF arrive en base64
    const texte = document.source.type === "text" ? document.source.data : "";
    const lignes = texte.split("\n").filter((ligne) => ligne.trim());
    return [
      `« ${document.title} », lue le ${retrieved_at}, ${texte.length} caractères de texte :`,
      ...lignes.slice(0, 8).map((ligne) => `  | ${ligne.slice(0, 110)}`),
      `  | … (${lignes.length} lignes en tout)`,
    ];
  }
  if (bloc.type === "bash_code_execution_tool_result") {
    if (bloc.content.type === "bash_code_execution_tool_result_error") return [`erreur : ${bloc.content.error_code}`];
    const { return_code, stdout, stderr } = bloc.content;
    return [
      `code retour ${return_code}`,
      ...stdout.trimEnd().split("\n").map((ligne) => `  > ${ligne}`),
      ...(stderr.trim() ? stderr.trimEnd().split("\n").map((ligne) => `  ! ${ligne}`) : []),
    ];
  }
  if (bloc.type === "text_editor_code_execution_tool_result") {
    if (bloc.content.type === "text_editor_code_execution_tool_result_error") return [`erreur : ${bloc.content.error_code}`];
    return [bloc.content.type];
  }
  return [bloc.type];
}
