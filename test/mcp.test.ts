import { PORT_BACK_OFFICE, PORT_MCP, SECRET } from "./environnement-mcp.ts";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { creerBackOffice } from "../kalyo-shop/app.ts";
import { creerServeurMcpHttp } from "../mcp-kalyo-shop/app.ts";
import { creerJeton, lireJeton } from "../mcp-kalyo-shop/jeton.ts";
import type { Session } from "../src/back-office.ts";

// Le serveur MCP du back-office, en HTTP, contre le vrai back-office de
// démonstration : un client MCP s’y connecte comme le ferait n’importe quelle
// application de Kalyo. Sans clé ni réseau.

const ADRESSE = new URL(`http://127.0.0.1:${PORT_MCP}/mcp`);
const journalBackOffice: string[] = [];
const journalMcp: string[] = [];
const backOffice = creerBackOffice({ journal: (ligne) => journalBackOffice.push(ligne) });
const serveurMcp = creerServeurMcpHttp({ secret: SECRET, journal: (ligne) => journalMcp.push(ligne) });

before(async () => {
  await backOffice.listen({ host: "127.0.0.1", port: PORT_BACK_OFFICE });
  await serveurMcp.listen({ host: "127.0.0.1", port: PORT_MCP });
});
after(async () => {
  await serveurMcp.close();
  await backOffice.close();
});
beforeEach(() => {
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
