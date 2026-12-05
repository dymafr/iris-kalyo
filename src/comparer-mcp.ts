import { parseArgs } from "node:util";
import type { BetaRunnableTool } from "@anthropic-ai/sdk/lib/tools/BetaRunnableTool";
import { boucleAgent } from "./agent.ts";
import type { Session } from "./back-office.ts";
import { calculerCout } from "./cout.ts";
import { outilsIris } from "./outils-iris.ts";
import { BETA_MCP, connecteurMcp, outilsMcpLocaux } from "./outils-mcp.ts";
import { MODELE } from "./repondre.ts";

// La même question de Léa, avec les mêmes outils du back-office, branchés de
// trois façons : les outils d’Iris dans son code, le serveur MCP appelé par ce
// code (client MCP du SDK), et le serveur MCP appelé par l’API (connecteur).
// Une seule réponse par variante : un exemple, pas une mesure. Ni documents ni
// historique : un prompt court et les quatre outils.
// Le back-office et le serveur MCP doivent tourner : npm run kalyo-shop et
// npm run mcp-kalyo-shop. Le connecteur demande l’adresse publique du serveur.
//   npm run comparer-mcp [-- --public https://…/mcp]
const { values } = parseArgs({
  options: {
    local: { type: "string", default: "http://localhost:3300/mcp" },
    public: { type: "string" },
  },
});
const session: Session = { boutique: "atelier-lumen", client: "lea" };
const SYSTEME =
  "Tu es Iris, l’assistante du service client de la boutique Atelier Lumen. Réponds au client en deux ou trois phrases, " +
  "à partir des résultats de tes outils.";
const QUESTION = "Bonjour, où en est ma suspension Halo ? Et je pourrai la renvoyer si elle ne va pas dans mon salon ?";

// Une variante : les outils que le runner exécute, et ce que la requête ajoute
// pour le connecteur
interface Variante {
  nom: string;
  brancher: () => Promise<{ outils: BetaRunnableTool[]; fermer?: () => Promise<void>; connecteur?: ReturnType<typeof connecteurMcp> }>;
}
const variantes: Variante[] = [
  { nom: "Outils d’Iris, exécutés par son code", brancher: async () => ({ outils: outilsIris(session) }) },
  { nom: "Serveur MCP, appelé par ce code (client MCP du SDK)", brancher: () => outilsMcpLocaux(session, undefined, values.local) },
];
const adressePublique = values.public;
if (adressePublique) {
  variantes.push({
    nom: "Serveur MCP, appelé par l’API (connecteur MCP)",
    brancher: async () => ({ outils: [], connecteur: connecteurMcp(session, adressePublique) }),
  });
}

console.log(`Client : ${QUESTION}`);
for (const { nom, brancher } of variantes) {
  const debut = performance.now();
  const { outils, fermer, connecteur } = await brancher();
  const { message, tours } = await boucleAgent(
    {
      model: MODELE,
      max_tokens: 2000,
      system: SYSTEME,
      messages: [{ role: "user", content: QUESTION }],
      output_config: { effort: "low" },
      ...(connecteur && { mcp_servers: connecteur.mcp_servers, tools: [connecteur.toolset], betas: [BETA_MCP] }),
    },
    session,
    { outils },
  );
  await fermer?.();
  const duree = (performance.now() - debut) / 1000;

  const texte = message.content
    .filter((bloc) => bloc.type === "text")
    .map((bloc) => bloc.text)
    .join("");
  const appels = tours.flatMap((tour) =>
    tour.content.filter((bloc) => bloc.type === "tool_use" || bloc.type === "mcp_tool_use").map((bloc) => bloc.name),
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
}
if (!adressePublique) console.log("\n(Le connecteur demande l’adresse publique du serveur : --public https://…/mcp)");
