import type { BetaToolUnion } from "@anthropic-ai/sdk/resources/beta/messages";
import { boucleAgent } from "./agent.ts";
import type { Session } from "./back-office.ts";
import { calculerCout } from "./cout.ts";
import { EXECUTION_CODE, LECTURE_PAGE } from "./outils-anthropic.ts";
import { outilsMaison } from "./outils-maison.ts";
import { MODELE } from "./repondre.ts";

// Les deux exemples du chapitre, chacun avec l’outil d’Anthropic puis avec
// l’outil maison qui fait le même travail : la page de suivi du transporteur, et
// le calcul du remboursement. Une seule réponse par variante, sur la même
// question d’Élise : un exemple, pas une mesure. Ni documents ni historique : un
// prompt court, les outils d’Iris et l’outil comparé. web_fetch est appelé
// par Claude lui-même (allowed_callers), sans frais par lecture. Seul dans sa
// requête, sans web_search ni web_fetch, code_execution est facturé au temps
// d’exécution, au-delà des heures gratuites : un coût que le total affiché
// ne compte pas.
// Le back-office doit tourner : npm run kalyo-shop
//   npm run comparer-outils
const session: Session = { boutique: "atelier-lumen", client: "elise" };
const { lirePageSuivi, calculerRemboursement } = outilsMaison(session);
const SYSTEME =
  "Tu es Iris, l’assistante du service client de la boutique Atelier Lumen. Réponds au client en deux ou trois phrases, " +
  "à partir des résultats de tes outils. Calcule tout montant avec un outil, jamais de tête.";

const EXEMPLES = [
  {
    titre: "La page de suivi du transporteur",
    question: "Bonjour, ma commande KS-105006 est arrivée abîmée. Le transporteur a-t-il signalé quelque chose ?",
    attendu: "INC-48213",
    variantes: [
      { nom: "web_fetch (Anthropic)", outil: LECTURE_PAGE },
      { nom: "lire_page_suivi (maison)", outil: lirePageSuivi },
    ],
  },
  {
    titre: "Le calcul du remboursement",
    question:
      "Bonjour, la suspension Halo de ma commande KS-105006 est arrivée cabossée. Si je me fais rembourser, combien vais-je récupérer exactement ?",
    attendu: "200,46",
    variantes: [
      { nom: "code_execution (Anthropic)", outil: EXECUTION_CODE },
      { nom: "calculer_remboursement (maison)", outil: calculerRemboursement },
    ],
  },
];

for (const { titre, question, attendu, variantes } of EXEMPLES) {
  console.log(`\n=== ${titre}\nClient : ${question}`);
  for (const { nom, outil } of variantes) {
    const debut = performance.now();
    const { message, tours } = await boucleAgent(
      {
        model: MODELE,
        max_tokens: 2000,
        system: SYSTEME,
        messages: [{ role: "user", content: question }],
        output_config: { effort: "low" },
        tools: [outil as BetaToolUnion],
      },
      session,
    );
    const duree = (performance.now() - debut) / 1000;

    const texte = message.content
      .filter((bloc) => bloc.type === "text")
      .map((bloc) => bloc.text)
      .join("");
    const appels = tours.flatMap((tour) =>
      tour.content.filter((bloc) => bloc.type === "tool_use" || bloc.type === "server_tool_use").map((bloc) => bloc.name),
    );
    // Les jetons envoyés, cache compris, sur toutes les requêtes de la réponse
    const entree = tours.reduce(
      (total, { usage }) =>
        total + usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
      0,
    );
    const sortie = tours.reduce((total, { usage }) => total + usage.output_tokens, 0);
    const cout = tours.reduce((total, tour) => total + calculerCout(MODELE, tour.usage), 0);

    console.log(`\n--- ${nom}`);
    console.log(`Iris : ${texte.trim()}`);
    console.log(`Outils appelés : ${appels.join(", ")}`);
    console.log(
      `${tours.length} requête(s), ${duree.toFixed(1)} s, ${entree} jetons en entrée, ${sortie} en sortie, ${cout.toFixed(4)} $`,
    );
    console.log(`« ${attendu} » dans la réponse : ${texte.includes(attendu) ? "oui" : "non"}`);
  }
}
