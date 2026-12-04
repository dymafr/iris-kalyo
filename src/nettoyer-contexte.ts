import { parseArgs } from "node:util";
import { boucleAgent } from "./agent.ts";
import { calculerCout } from "./cout.ts";
import { EXECUTION_CODE, LECTURE_PAGE, RECHERCHE_WEB } from "./outils-anthropic.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { MODELE } from "./repondre.ts";

// Le nettoyage du contexte (bêta), forcé sur une réponse d’Iris : un seuil si
// bas qu’il se déclenche dès que trois appels d’outils sont dans la requête.
// Tour par tour : les jetons envoyés, ceux relus dans le cache, les outils
// appelés, et ce que l’API a retiré. Ni documents ni historique : le prompt
// système, les outils et la question. Le back-office doit tourner :
// npm run kalyo-shop
//   npm run nettoyage -- [--client elise] ["message du client"]
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { client: { type: "string", default: "elise" } },
});
const boutique = "atelier-lumen";
const question =
  positionals[0] ??
  "Bonjour, ma commande KS-105006 est arrivée hier, carton écrasé et suspension Halo cabossée. Que dit la loi sur un colis abîmé ? Le transporteur a-t-il signalé quelque chose ? Et combien vais-je récupérer si je me fais rembourser la suspension ?";
console.log(`Client : ${question}\n`);

const { message, tours } = await boucleAgent(
  {
    model: MODELE,
    max_tokens: 2000,
    system: construirePromptSysteme(chargerBoutique(boutique)),
    messages: [{ role: "user", content: question }],
    output_config: { effort: "low" },
    tools: [RECHERCHE_WEB, LECTURE_PAGE, EXECUTION_CODE],
    // Le cache automatique d’Iris : un nettoyage invalide le cache à partir du
    // premier résultat retiré
    cache_control: { type: "ephemeral" },
    betas: ["context-management-2025-06-27"],
    context_management: {
      edits: [
        {
          type: "clear_tool_uses_20250919",
          // Le nettoyage se déclenche dès que la requête contient trois appels
          // d’outils (en production : un nombre de jetons, bien plus haut)
          trigger: { type: "tool_uses", value: 3 },
          // Les deux appels les plus récents gardent leur résultat
          keep: { type: "tool_uses", value: 2 },
          // suivre_commande n’est jamais retiré : web_fetch ne lit que l’adresse qu’il donne
          exclude_tools: ["suivre_commande"],
        },
      ],
    },
  },
  { boutique, client: values.client! },
);

// Les jetons de chaque requête, cache compris, et le nettoyage qu’elle a subi
for (const [i, tour] of tours.entries()) {
  const { input_tokens, cache_creation_input_tokens, cache_read_input_tokens } = tour.usage;
  const entree = input_tokens + (cache_creation_input_tokens ?? 0) + (cache_read_input_tokens ?? 0);
  const appels = tour.content.filter((bloc) => bloc.type === "tool_use" || bloc.type === "server_tool_use");
  console.log(
    `Tour ${i + 1} : ${entree} jetons en entrée, dont ${cache_read_input_tokens ?? 0} relus dans le cache ; outils appelés : ${appels.map((appel) => appel.name).join(", ") || "aucun"}`,
  );
  for (const nettoyage of tour.context_management?.applied_edits ?? []) {
    if (nettoyage.type === "clear_tool_uses_20250919") {
      console.log(`  Nettoyage : ${nettoyage.cleared_tool_uses} résultat(s) d’outils retiré(s), ${nettoyage.cleared_input_tokens} jetons`);
    }
  }
}

const texte = message.content
  .filter((bloc) => bloc.type === "text")
  .map((bloc) => bloc.text)
  .join("");
const cout = tours.reduce((total, tour) => total + calculerCout(MODELE, tour.usage), 0);
console.log(`\nIris : ${texte.trim()}`);
console.log(`\nstop_reason : ${message.stop_reason}, ${tours.length} tour(s), ${cout.toFixed(4)} $`);
