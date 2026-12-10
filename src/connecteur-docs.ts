import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { calculerCout } from "./cout.ts";
import { creerClient } from "./client.ts";

// Le même serveur MCP que npm run mcp-rappel, cette fois appelé par l’API : le
// connecteur MCP. La requête donne l’adresse du serveur (mcp_servers) et
// l’ensemble de ses outils (mcp_toolset) ; l’API s’y connecte, liste ses
// outils, exécute les appels que Claude demande, et rend tout dans la réponse.
// Le code n’exécute rien.
//   npm run connecteur-docs [-- "Quel en-tête bêta active le connecteur MCP ?"]
const { positionals } = parseArgs({ allowPositionals: true });
const question = positionals[0] ?? "Quel en-tête bêta faut-il pour utiliser le connecteur MCP de l’API ? Réponds en deux phrases.";

const MODELE = "claude-opus-5-5"; // celui d’Iris
const anthropic = creerClient({ timeout: 60_000 });

const requete: Anthropic.Beta.MessageCreateParamsNonStreaming = {
  model: MODELE,
  max_tokens: 1500,
  output_config: { effort: "low" },
  messages: [{ role: "user", content: question }],
  // Le serveur : une adresse publique en https, et un nom, que l’ensemble
  // d’outils reprend. Ce serveur n’exige pas de jeton : pas d’authorization_token.
  mcp_servers: [{ type: "url", url: "https://platform.claude.com/docs/mcp", name: "docs-claude" }],
  // Tous les outils du serveur, tels qu’il les décrit
  tools: [{ type: "mcp_toolset", mcp_server_name: "docs-claude" }],
  // Le connecteur est en bêta
  betas: ["mcp-client-2026-09-15"],
};
console.log(`Question : ${question}\n`);
console.log(`mcp_servers : ${JSON.stringify(requete.mcp_servers)}`);
console.log(`tools : ${JSON.stringify(requete.tools)}\n`);

const debut = performance.now();
const message = await anthropic.beta.messages.create(requete);
const duree = ((performance.now() - debut) / 1000).toFixed(1);

// La réponse, bloc par bloc : la liste des outils du serveur (mcp_tool_listing),
// l’appel d’outil (mcp_tool_use), son résultat (mcp_tool_result), rendu par le
// serveur MCP, puis le texte de Claude. Renvoyée telle quelle dans la requête
// suivante, la liste évite à l’API de redemander ses outils au serveur.
for (const bloc of message.content) {
  if (bloc.type === "mcp_tool_listing") {
    console.log(`[mcp_tool_listing] ${bloc.mcp_server_name} : ${bloc.tools.length} outil(s), ${bloc.tools.map((outil) => outil.name).join(", ")}`);
  } else if (bloc.type === "mcp_tool_use") {
    console.log(`[mcp_tool_use] ${bloc.server_name} / ${bloc.name} ${JSON.stringify(bloc.input)} (id ${bloc.id})`);
  } else if (bloc.type === "mcp_tool_result") {
    const texte = typeof bloc.content === "string" ? bloc.content : bloc.content.map((partie) => partie.text).join("\n");
    const lignes = texte.split("\n").filter((ligne) => ligne.trim());
    console.log(`[mcp_tool_result] pour ${bloc.tool_use_id}, is_error : ${bloc.is_error}, ${texte.length} caractères :`);
    for (const ligne of lignes.slice(0, 6)) console.log(`  | ${ligne.slice(0, 110)}`);
    if (lignes.length > 6) console.log(`  | … (${lignes.length} lignes en tout)`);
  } else if (bloc.type === "text") {
    console.log(`[text] ${bloc.text}`);
  } else {
    console.log(`[${bloc.type}]`);
  }
}

// Les jetons : les définitions des outils du serveur et ses résultats sont lus
// en entrée
const { usage } = message;
console.log(`\nstop_reason : ${message.stop_reason}, en ${duree} s`);
console.log(`Jetons : ${usage.input_tokens} en entrée, ${usage.output_tokens} en sortie`);
console.log(`Coût : ${calculerCout(MODELE, usage).toFixed(4)} $`);
