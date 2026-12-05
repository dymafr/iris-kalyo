import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { lireJeton } from "../mcp-kalyo-shop/jeton.ts";
import { DUREE_JETON_AGENT, fermerCoffre, jetonDuDossier, ouvrirCoffre } from "../src/coffre.ts";
import { demarrerFausseApiAgents } from "../src/fausse-api-agents.ts";
import { chargerDossier } from "../src/reclamations.ts";

// Le coffre d’un dossier, contre une fausse API servie en local : aucun coffre
// n’est créé chez Anthropic
const SECRET = "un-secret-de-test-assez-long-pour-signer-des-jetons";
const SERVEUR = "https://mcp.kalyo.example/mcp";
const dossier = chargerDossier("KS-104950");

describe("le jeton d’Iris Réclamations", () => {
  it("porte la boutique et le client du dossier, pour une heure", () => {
    const maintenant = Date.parse("2026-12-05T10:00:00Z");
    const jeton = jetonDuDossier(dossier, SECRET, maintenant);
    assert.deepEqual(lireJeton(jeton, SECRET, maintenant), {
      boutique: "atelier-lumen",
      client: "noe",
      exp: maintenant / 1000 + DUREE_JETON_AGENT,
    });
    assert.equal(lireJeton(jeton, SECRET, maintenant + DUREE_JETON_AGENT * 1000), null);
  });
});

describe("le coffre d’un dossier, contre une fausse API des agents gérés", () => {
  let api: Awaited<ReturnType<typeof demarrerFausseApiAgents>>;
  let anthropic: Anthropic;
  before(async () => {
    api = await demarrerFausseApiAgents({ evenements: [] });
    anthropic = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 });
  });
  after(() => api.fermer());

  it("garde le jeton pour l’adresse du serveur MCP, puis s’archive", async () => {
    const { coffre, identifiant } = await ouvrirCoffre(anthropic, dossier, SERVEUR, "jeton-de-test");
    await fermerCoffre(anthropic, coffre.id);
    assert.deepEqual(
      api.requetes.map((requete) => `${requete.methode} ${requete.chemin}`),
      ["POST /v1/vaults", `POST /v1/vaults/${coffre.id}/credentials`, `POST /v1/vaults/${coffre.id}/archive`],
    );
    assert.match(String(api.requetes[0]?.entetes["anthropic-beta"]), /managed-agents-2026-04-01/);
    assert.deepEqual(api.requetes[0]?.corps.metadata, { boutique: "atelier-lumen", client: "noe", commande: "KS-104950" });
    assert.deepEqual(api.requetes[1]?.corps.auth, { type: "static_bearer", mcp_server_url: SERVEUR, token: "jeton-de-test" });
    assert.ok(!JSON.stringify(identifiant).includes("jeton-de-test"));
  });
});
