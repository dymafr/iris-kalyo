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

// La lecture d’une page web, dernière version : l’API télécharge la page et en
// extrait le texte. Pas de frais par lecture : elle se paie en jetons, ceux du
// texte de la page.
export const LECTURE_PAGE: Anthropic.Beta.BetaWebFetchTool20260318 = {
  type: "web_fetch_20260318",
  name: "web_fetch",
  // Appelée par Claude lui-même, comme la recherche : sans filtrage dynamique,
  // le texte de la page entre dans le contexte, et la réponse peut la citer
  allowed_callers: ["direct"],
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

// L’exécution de code, dernière version : Claude écrit un programme Python et
// l’exécute dans un conteneur isolé, chez Anthropic, dont le code n’a pas accès
// à internet. Le code et ce qu’il affiche reviennent dans la réponse : le
// calcul se relit et se vérifie. Les variables restent d’un appel à l’autre
// dans le même conteneur, et un appel s’arrête au bout de 90 secondes. Gratuite
// ici, parce que la requête a aussi web_search et web_fetch en version
// 20260209 ou plus récente ; seule, elle est facturée au temps d’exécution
// (5 minutes au moins), au-delà de 1 550 heures offertes par mois.
export const EXECUTION_CODE: Anthropic.Beta.BetaCodeExecutionTool20260521 = {
  type: "code_execution_20260521",
  name: "code_execution",
};

// L’entrée d’un appel aux outils d’Anthropic, lisible dans le terminal : le
// programme Python, la commande lancée ou le fichier écrit, ligne par ligne, ou
// l’entrée en JSON
export function decrireEntree(appel: Anthropic.Beta.BetaServerToolUseBlock): string[] {
  const { code, command, path, file_text } = appel.input as { code?: string; command?: string; path?: string; file_text?: string };
  const lignes = (texte: string) => texte.trimEnd().split("\n").map((ligne) => `  ${ligne}`);
  if (appel.name === "code_execution" && code !== undefined) return ["(programme Python) :", ...lignes(code)];
  if (appel.name === "bash_code_execution") return [`$ ${command}`];
  if (appel.name === "text_editor_code_execution" && file_text !== undefined) return [`${command} ${path} :`, ...lignes(file_text)];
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
  // Une commande Bash ou un fichier écrit, si Claude en passe par là
  if (bloc.type === "bash_code_execution_tool_result") {
    if (bloc.content.type === "bash_code_execution_tool_result_error") return [`erreur : ${bloc.content.error_code}`];
    return sortie(bloc.content.return_code, bloc.content.stdout, bloc.content.stderr);
  }
  if (bloc.type === "text_editor_code_execution_tool_result") {
    if (bloc.content.type === "text_editor_code_execution_tool_result_error") return [`erreur : ${bloc.content.error_code}`];
    return [bloc.content.type];
  }
  return [bloc.type];
}
