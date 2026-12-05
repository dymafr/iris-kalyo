import { parseArgs } from "node:util";

// Le protocole MCP à nu : les messages JSON-RPC qu’un client échange avec un
// serveur MCP distant, envoyés à la main avec fetch, sans SDK. Par défaut, le
// serveur MCP public de la documentation de Claude, qui n’exige aucun jeton.
//   npm run mcp-rappel [-- --serveur https://…/mcp] [-- --recherche "mcp_toolset"]
const { values } = parseArgs({
  options: {
    serveur: { type: "string", default: "https://platform.claude.com/docs/mcp" },
    recherche: { type: "string", default: "MCP connector" },
  },
});
const URL_SERVEUR = values.serveur;

// La révision du protocole que ce client parle : celle de la poignée de main
// initialize, que parle le serveur de la documentation
const VERSION = "2025-11-25";

// Ce que le serveur a fixé à la poignée de main, renvoyé ensuite à chaque requête
let enTetesSession: Record<string, string> = {};
let numero = 0;

// Une requête JSON-RPC (un id, une méthode, des paramètres), en POST sur
// l’unique adresse du serveur. Le transport Streamable HTTP répond en JSON, ou
// en flux SSE dont un événement porte la réponse.
async function envoyer(method: string, params?: object): Promise<any> {
  const message = { jsonrpc: "2.0", id: ++numero, method, ...(params && { params }) };
  console.log(`\n→ ${JSON.stringify(message)}`);
  const reponse = await fetch(URL_SERVEUR, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...enTetesSession,
    },
    body: JSON.stringify(message),
  });
  if (!reponse.ok) throw new Error(`HTTP ${reponse.status} : ${await reponse.text()}`);
  // Un serveur qui garde des sessions donne son identifiant à la poignée de main
  const session = reponse.headers.get("mcp-session-id");
  if (session) enTetesSession["Mcp-Session-Id"] = session;

  const texte = await reponse.text();
  const json = (reponse.headers.get("content-type") ?? "").includes("text/event-stream")
    ? texte
        .split("\n")
        .filter((ligne) => ligne.startsWith("data: "))
        .map((ligne) => JSON.parse(ligne.slice(6)))
        .find((evenement) => evenement.id === message.id)
    : JSON.parse(texte);
  if (json.error) throw new Error(`Erreur JSON-RPC ${json.error.code} : ${json.error.message}`);
  return json.result;
}

// Une notification : un message sans id, qui n’attend pas de réponse
async function notifier(method: string): Promise<void> {
  const message = { jsonrpc: "2.0", method };
  console.log(`\n→ ${JSON.stringify(message)}`);
  const reponse = await fetch(URL_SERVEUR, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...enTetesSession },
    body: JSON.stringify(message),
  });
  console.log(`← HTTP ${reponse.status}, sans corps`);
}

// Un texte long, ramené à une ligne et à n caractères
const court = (texte = "", n = 110) => {
  const ligne = texte.replace(/\s+/g, " ").trim();
  return ligne.length > n ? `${ligne.slice(0, n)}…` : ligne;
};

console.log(`Serveur MCP : ${URL_SERVEUR} (transport Streamable HTTP)`);

// 1. La poignée de main : le client dit quelle révision il parle et ce qu’il
// sait faire ; le serveur répond avec la sienne, son nom et ses capacités
const init = await envoyer("initialize", {
  protocolVersion: VERSION,
  capabilities: {},
  clientInfo: { name: "iris-kalyo", version: "1.0.0" },
});
console.log(`← révision ${init.protocolVersion}, serveur ${init.serverInfo.name} ${init.serverInfo.version}`);
console.log(`  capacités : ${JSON.stringify(init.capabilities)}`);
if (init.instructions) console.log(`  instructions : « ${court(init.instructions, 160)} »`);
enTetesSession["MCP-Protocol-Version"] = init.protocolVersion;
await notifier("notifications/initialized");

// 2. Les outils du serveur : pour chacun, un nom, une description et le schéma
// JSON de son entrée, comme la définition d’un outil de l’API
const { tools } = await envoyer("tools/list");
console.log(`← ${tools.length} outil(s) :`);
for (const outil of tools) {
  const proprietes = Object.keys(outil.inputSchema?.properties ?? {});
  const requis = outil.inputSchema?.required ?? [];
  console.log(`  ${outil.name} : ${court(outil.description, 90)}`);
  console.log(`    entrée : ${proprietes.join(", ") || "aucune"}${requis.length ? ` (requis : ${requis.join(", ")})` : ""}`);
  if (outil.annotations) console.log(`    annotations : ${JSON.stringify(outil.annotations)}`);
}

// 3. Un appel d’outil : son nom et ses arguments. Le résultat est une liste de
// blocs de contenu (du texte ici), et isError dit si l’outil a échoué.
const outil = tools.find((o: { name: string }) => o.name === "search_docs") ?? tools[0];
const nomArgument = outil.inputSchema?.required?.[0] ?? "query";
const avecLimite = "limit" in (outil.inputSchema?.properties ?? {});
const resultat = await envoyer("tools/call", {
  name: outil.name,
  arguments: { [nomArgument]: values.recherche, ...(avecLimite && { limit: 3 }) },
});
console.log(`← isError : ${resultat.isError ?? false}, ${resultat.content.length} bloc(s) de contenu`);
for (const bloc of resultat.content) {
  if (bloc.type !== "text") {
    console.log(`  [${bloc.type}]`);
    continue;
  }
  const lignes = bloc.text.split("\n").filter((ligne: string) => ligne.trim());
  for (const ligne of lignes.slice(0, 10)) console.log(`  | ${court(ligne)}`);
  if (lignes.length > 10) console.log(`  | … (${lignes.length} lignes en tout)`);
}
