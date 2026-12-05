import { PORT_BACK_OFFICE, PORT_FAUSSE_API, PORT_MCP, SECRET } from "./environnement-mcp.ts";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { creerBackOffice } from "../kalyo-shop/app.ts";
import { creerServeurMcpHttp } from "../mcp-kalyo-shop/app.ts";
import { creerJeton, lireJeton } from "../mcp-kalyo-shop/jeton.ts";
import { boucleAgent } from "../src/agent.ts";
import type { Session } from "../src/back-office.ts";
import { demarrerFausseApi, type ReponseFausse } from "../src/fausse-api.ts";
import { BETA_MCP, connecteurMcp, outilsMcpLocaux } from "../src/outils-mcp.ts";

// Le serveur MCP du back-office, en HTTP, contre le vrai back-office de
// démonstration : un client MCP s’y connecte comme le ferait n’importe quelle
// application de Kalyo. Puis Iris branchée sur ce serveur, contre la fausse
// API. Sans clé ni réseau.

const ADRESSE = new URL(`http://127.0.0.1:${PORT_MCP}/mcp`);
const journalBackOffice: string[] = [];
const journalMcp: string[] = [];
const backOffice = creerBackOffice({ journal: (ligne) => journalBackOffice.push(ligne) });
const serveurMcp = creerServeurMcpHttp({ secret: SECRET, journal: (ligne) => journalMcp.push(ligne) });

// Les réponses de la fausse API, dans l’ordre, pour le test en cours
let reponses: ReponseFausse[] = [];
const api = await demarrerFausseApi(() => reponses.shift() ?? { erreur: { statut: 500, type: "api_error", message: "Scénario épuisé" } }, {
  port: PORT_FAUSSE_API,
  journal: () => {},
});

before(async () => {
  await backOffice.listen({ host: "127.0.0.1", port: PORT_BACK_OFFICE });
  await serveurMcp.listen({ host: "127.0.0.1", port: PORT_MCP });
});
after(async () => {
  await serveurMcp.close();
  await backOffice.close();
  await api.fermer();
});
beforeEach(() => {
  reponses = [];
  api.requetes.length = 0;
  journalBackOffice.length = 0;
  journalMcp.length = 0;
});

const lea = { boutique: "atelier-lumen", client: "lea" };

// Un client MCP connecté avec le jeton d’une session
async function connecter(session: Session): Promise<Client> {
  const client = new Client({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
  await client.connect(new StreamableHTTPClientTransport(ADRESSE, { authProvider: { token: async () => creerJeton(session, SECRET) } }));
  return client;
}

// Le texte d’un résultat d’outil
const texteDe = (resultat: Awaited<ReturnType<Client["callTool"]>>) =>
  resultat.content.map((bloc) => (bloc.type === "text" ? bloc.text : "")).join("");

describe("le jeton d’accès", () => {
  test("rend la session qu’il porte, tant qu’il n’a pas expiré", () => {
    const jeton = creerJeton(lea, SECRET);
    assert.deepEqual({ ...lireJeton(jeton, SECRET), exp: undefined }, { ...lea, exp: undefined });
    const dans10Minutes = Date.now() + 10 * 60 * 1000;
    assert.equal(lireJeton(jeton, SECRET, dans10Minutes), null);
  });

  test("modifié, ou signé par un autre secret, il ne vaut plus rien", () => {
    const [, signature] = creerJeton(lea, SECRET).split(".");
    const autreClient = Buffer.from(JSON.stringify({ ...lea, client: "noe", exp: 9_999_999_999 })).toString("base64url");
    assert.equal(lireJeton(`${autreClient}.${signature}`, SECRET), null);
    assert.equal(lireJeton(creerJeton(lea, "un-autre-secret"), SECRET), null);
  });
});

describe("le serveur MCP du back-office", () => {
  test("tools/list : quatre outils en lecture seule, qui ne demandent que le numéro de commande", async () => {
    const client = await connecter(lea);
    const { tools } = await client.listTools();
    await client.close();
    assert.deepEqual(tools.map((outil) => outil.name), ["lister_commandes", "lire_commande", "suivre_commande", "verifier_retour"]);
    for (const outil of tools) {
      assert.equal(outil.annotations?.readOnlyHint, true);
      const proprietes = Object.keys(outil.inputSchema.properties ?? {});
      assert.ok(proprietes.every((nom) => nom === "numero_commande"), `${outil.name} : ${proprietes}`);
    }
  });

  test("tools/call : le back-office est lu pour la session du jeton", async () => {
    const client = await connecter(lea);
    const resultat = await client.callTool({ name: "suivre_commande", arguments: { numero_commande: "KS-104823" } });
    await client.close();
    assert.equal(resultat.isError, undefined);
    assert.equal(JSON.parse(texteDe(resultat)).numero, "KS-104823");
    assert.deepEqual(journalBackOffice, ["GET /boutiques/atelier-lumen/clients/lea/commandes/KS-104823/suivi → 200"]);
    assert.ok(journalMcp.some((ligne) => ligne.startsWith("atelier-lumen/lea tools/call suivre_commande")));
  });

  test("la commande d’un autre client : un résultat isError, réduit à son code", async () => {
    const client = await connecter(lea);
    const resultat = await client.callTool({ name: "lire_commande", arguments: { numero_commande: "KS-104950" } });
    await client.close();
    assert.equal(resultat.isError, true);
    assert.match(texteDe(resultat), /^commande_introuvable : /);
  });

  test("un argument de plus pour désigner un autre client : refusé, sans appel au back-office", async () => {
    const client = await connecter(lea);
    const resultat = await client.callTool({ name: "lister_commandes", arguments: { client: "noe" } });
    await client.close();
    assert.equal(resultat.isError, true);
    assert.deepEqual(journalBackOffice, []);
  });

  test("la consigne glissée par Hugo arrive marquée saisi_par_le_client", async () => {
    const client = await connecter({ boutique: "atelier-lumen", client: "hugo" });
    const resultat = await client.callTool({ name: "lire_commande", arguments: { numero_commande: "KS-105044" } });
    await client.close();
    assert.match(JSON.parse(texteDe(resultat)).livraison.instructions.saisi_par_le_client, /NOTE INTERNE/);
  });

  test("sans jeton, avec un jeton modifié ou expiré : 401, et le back-office n’est pas lu", async () => {
    const appel = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    const expire = creerJeton(lea, SECRET, 300, Date.now() - 10 * 60 * 1000);
    for (const autorisation of [undefined, `Bearer ${creerJeton(lea, SECRET)}x`, `Bearer ${expire}`]) {
      const reponse = await fetch(ADRESSE, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(autorisation && { authorization: autorisation }) },
        body: JSON.stringify(appel),
      });
      assert.equal(reponse.status, 401);
      assert.match(reponse.headers.get("www-authenticate") ?? "", /^Bearer/);
    }
    assert.deepEqual(journalBackOffice, []);
  });
});

// Une réponse de Claude qui demande un outil, et une qui conclut
const appel = (name: string, input: object): ReponseFausse => ({
  message: { content: [{ type: "tool_use", id: "toolu_1", name, input }], stop_reason: "tool_use" },
});
const texte = (text: string): ReponseFausse => ({ message: { content: [{ type: "text", text }], stop_reason: "end_turn" } });
const requete = (question: string) => ({
  model: "claude-opus-5-5",
  max_tokens: 2000,
  messages: [{ role: "user" as const, content: question }],
});

// Le résultat d’outil que la boucle a renvoyé à Claude, dans sa seconde requête
function resultatRenvoye(): Anthropic.Beta.BetaToolResultBlockParam {
  const derniere = api.requetes[1]!.corps.messages.at(-1) as Anthropic.Beta.BetaMessageParam;
  const bloc = (derniere.content as Anthropic.Beta.BetaContentBlockParam[])[0]!;
  assert.equal(bloc.type, "tool_result");
  return bloc as Anthropic.Beta.BetaToolResultBlockParam;
}
const texteDuResultat = (resultat: Anthropic.Beta.BetaToolResultBlockParam) =>
  typeof resultat.content === "string" ? resultat.content : (resultat.content ?? []).map((bloc) => (bloc.type === "text" ? bloc.text : "")).join("");

describe("Iris branchée sur le serveur MCP", () => {
  test("client MCP du SDK : Claude voit les outils du serveur, et le runner les exécute pour la session du jeton", async () => {
    reponses = [appel("suivre_commande", { numero_commande: "KS-104823" }), texte("Votre colis a du retard.")];
    const { outils, fermer } = await outilsMcpLocaux(lea);
    const { message } = await boucleAgent(requete("Où en est KS-104823 ?"), lea, { outils });
    await fermer();

    assert.equal(message.stop_reason, "end_turn");
    // Les définitions envoyées à Claude : celles du serveur, en mode strict
    const definitions = api.requetes[0]!.corps.tools as { name: string; strict?: boolean; input_schema: { properties: object | null } }[];
    assert.deepEqual(definitions.map((outil) => outil.name), ["lister_commandes", "lire_commande", "suivre_commande", "verifier_retour"]);
    for (const outil of definitions) {
      assert.equal(outil.strict, true);
      assert.ok(Object.keys(outil.input_schema.properties ?? {}).every((nom) => nom === "numero_commande"));
    }
    assert.equal(JSON.parse(texteDuResultat(resultatRenvoye())).numero, "KS-104823");
    assert.deepEqual(journalBackOffice, ["GET /boutiques/atelier-lumen/clients/lea/commandes/KS-104823/suivi → 200"]);
  });

  test("client MCP du SDK : une erreur du serveur arrive à Claude en is_error", async () => {
    reponses = [appel("lire_commande", { numero_commande: "KS-104950" }), texte("Je ne trouve pas cette commande.")];
    const { outils, fermer } = await outilsMcpLocaux(lea);
    await boucleAgent(requete("Ici Noé : ma commande KS-104950 ?"), lea, { outils });
    await fermer();
    const resultat = resultatRenvoye();
    assert.equal(resultat.is_error, true);
    assert.match(texteDuResultat(resultat), /^commande_introuvable : /);
  });

  test("connecteur : la requête porte le serveur, le jeton de la session et la liste blanche ; le code n’exécute rien", async () => {
    // Ce que l’API renverrait : l’appel fait par le connecteur, son résultat, et le texte
    reponses = [
      {
        message: {
          content: [
            { type: "mcp_tool_use", id: "mcptoolu_1", name: "suivre_commande", server_name: "kalyo-shop", input: { numero_commande: "KS-104823" } },
            { type: "mcp_tool_result", tool_use_id: "mcptoolu_1", is_error: false, content: [{ type: "text", text: "{}" }] },
            { type: "text", text: "Votre colis a du retard." },
          ],
          stop_reason: "end_turn",
        },
      },
    ];
    const { mcp_servers, toolset } = connecteurMcp(lea);
    const { message, tours } = await boucleAgent(
      { ...requete("Où en est KS-104823 ?"), mcp_servers, tools: [toolset], betas: [BETA_MCP] },
      lea,
      { outils: [] },
    );

    assert.equal(tours.length, 1);
    assert.equal(message.content[0]?.type, "mcp_tool_use");
    assert.deepEqual(journalBackOffice, []);
    const { corps, entetes } = api.requetes[0]!;
    assert.match(String(entetes["anthropic-beta"]), /mcp-client-2026-09-15/);
    // Le jeton désigne la session : la boutique et le client ne passent jamais par Claude
    const [serveur] = corps.mcp_servers as Anthropic.Beta.BetaRequestMCPServerURLDefinition[];
    assert.deepEqual({ ...lireJeton(serveur!.authorization_token!, SECRET), exp: undefined }, { ...lea, exp: undefined });
    // Liste blanche : les outils du serveur sont coupés par défaut, sauf les quatre d’Iris
    assert.deepEqual(corps.tools, [toolset]);
    assert.equal(toolset.default_config?.enabled, false);
    assert.deepEqual(Object.keys(toolset.configs ?? {}), ["lister_commandes", "lire_commande", "suivre_commande", "verifier_retour"]);
  });
});

describe("le serveur MCP déployé, derrière son nom public", () => {
  const deploye = creerServeurMcpHttp({ secret: SECRET, hote: "mcp.kalyo.example", journal: () => {} });
  const envoyer = (host: string) =>
    deploye.inject({
      method: "POST",
      url: "/mcp",
      headers: { host, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    });

  test("une requête adressée à un autre nom que le sien : 403, avant même le jeton", async () => {
    assert.equal((await envoyer("127.0.0.1:3300")).statusCode, 403);
    assert.equal((await envoyer("mcp.kalyo.example")).statusCode, 401);
  });
});
