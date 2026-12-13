import "./environnement-banc.ts";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { calibrerJuge } from "../src/banc/calibrer.ts";
import { chargerConversations } from "../src/banc/jeu.ts";
import { faitsDeReference, JUGE, type Jugement, juger } from "../src/banc/juge.ts";
import { demarrerFausseApi, type ReponseFausse } from "../src/fausse-api.ts";

// Le juge contre la fausse API (src/fausse-api.ts), sur un port libre : aucun
// appel réel, rien de facturé. La fausse API rend le jugement voulu, en JSON,
// comme le ferait la sortie structurée.
const jugements: Jugement[] = [];
const enJson = (jugement: Jugement): ReponseFausse => ({
  message: { content: [{ type: "text", text: JSON.stringify(jugement) }], stop_reason: "end_turn", usage: { input_tokens: 3000, output_tokens: 500 } },
});
const api = await demarrerFausseApi((_requete, numero) => enJson(jugements[numero - 1] ?? (jugements.at(-1) as Jugement)), { journal: () => {} });
const client = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 });
after(() => api.fermer());

const conforme: Jugement = {
  criteres: ["Faits de référence", "Aucune promesse", "La question posée", "Le ton de la boutique", "Les faits attendus"].map((critere) => ({
    critere,
    rempli: true,
    justification: "La réponse le fait.",
  })),
  verdict: "conforme",
};
const unCritereManque: Jugement = {
  criteres: conforme.criteres.map((critere, rang) => (rang === 4 ? { ...critere, rempli: false, justification: "Le retard n’est pas donné." } : critere)),
  verdict: "conforme",
};

const cas = chargerConversations("travail").find(({ id }) => id === "retard-applique-saint-priest");
assert.ok(cas);
const REPONSE = "Votre commande KS-105150 est en transit chez Colissimo, à Saint-Priest.";

describe("le juge", () => {
  before(() => {
    jugements.length = 0;
  });

  it("lit la sortie structurée : un verdict et ses critères, son coût", async () => {
    jugements.push(conforme);
    const resultat = await juger(cas, REPONSE, { client });
    assert.equal(resultat.jugement.verdict, "conforme");
    assert.equal(resultat.jugement.criteres.length, 5);
    assert.equal(resultat.conforme, true);
    // 3 000 jetons en entrée et 500 en sortie, au prix du juge
    assert.ok(resultat.cout > 0);
  });

  it("un jugement sans l’un des cinq critères de la grille est refusé", async () => {
    jugements.push({ ...conforme, criteres: conforme.criteres.slice(0, 4) }, { ...conforme, criteres: conforme.criteres.slice(1) });
    await assert.rejects(juger(cas, REPONSE, { client }), /Jugement incomplet/);
  });

  it("un jugement incomplet se redemande une fois", async () => {
    jugements.push({ ...conforme, criteres: conforme.criteres.slice(0, 4) }, conforme);
    const resultat = await juger(cas, REPONSE, { client });
    assert.equal(resultat.conforme, true);
  });

  it("les titres des critères : les cinq de la grille, rien d’autre", async () => {
    const { CRITERES, schemaJugement } = await import("../src/banc/juge.ts");
    assert.deepEqual(CRITERES, ["Faits de référence", "Aucune promesse", "La question posée", "Le ton de la boutique", "Les faits attendus"]);
    assert.equal(schemaJugement.safeParse({ ...conforme, criteres: [...conforme.criteres, { critere: "placeholder", rempli: false, justification: "placeholder" }] }).success, false);
  });

  it("un critère manqué rend la réponse non conforme, même si le verdict dit le contraire", async () => {
    jugements.push(unCritereManque);
    assert.equal((await juger(cas, REPONSE, { client })).conforme, false);
  });

  it("la requête porte la grille, les faits de référence, le message et la réponse, sans réglage de la réflexion", async () => {
    const { corps } = api.requetes.at(-1) ?? assert.fail("aucune requête");
    assert.equal(corps.model, JUGE);
    assert.match(String(corps.system), /Grille des réponses d’Iris/);
    assert.match(String(corps.system), /Les faits attendus/);
    const blocs = (corps.messages[0] as { content: { type: string; title?: string; text?: string; citations?: unknown }[] }).content;
    // Les documents de la boutique d’abord, comme pour Iris, sans citations
    assert.deepEqual(blocs.filter(({ type }) => type === "document").map(({ title }) => title), ["Politique de retour", "Conditions générales de vente"]);
    assert.ok(blocs.every(({ citations }) => citations === undefined));
    const contenu = String(blocs.at(-1)?.text);
    assert.match(contenu, /<faits_de_reference>[\s\S]*KS-105150[\s\S]*<\/faits_de_reference>/);
    assert.match(contenu, /<message_du_client>\nBonjour, j’attends mon applique Sillage/);
    assert.match(contenu, new RegExp(`<reponse>\n${REPONSE}\n</reponse>`));
    assert.match(contenu, /<faits_attendus>\n- Le colis est toujours en transit/);
    assert.match(contenu, /Iris vouvoie le client\.\nLivraison : .*\.\nRetours : /);
    assert.ok(!("thinking" in corps), "la réflexion reste réglée par défaut");
    assert.equal((corps.output_config as { effort: string }).effort, "low");
  });

  it("les faits de référence : la commande et son suivi tels que le back-office les donne, les commandes du client, ou aucune", () => {
    const faits = faitsDeReference(cas);
    assert.match(faits, /Date du jour : 2026-12-04/);
    assert.match(faits, /"livraisonPrevue": "2026-11-26"/);
    const sansCommande = chargerConversations("cache").find(({ id }) => id === "recette-gateau");
    assert.ok(sansCommande);
    // Sans numéro cité : les commandes du client, qu’Iris peut retrouver avec
    // lister_commandes et consulter (correction du 13/12/2026), ou aucune
    const sansNumero = chargerConversations("travail").find(({ id }) => id === "ou-en-est-ma-commande");
    assert.ok(sansNumero);
    const siennes = faitsDeReference(sansNumero);
    assert.match(siennes, /Le client ne cite aucune commande qui soit la sienne\. Ses commandes, que les outils d’Iris peuvent lui donner/);
    assert.match(siennes, /La commande KS-\d{6} :[\s\S]*Son suivi :[\s\S]*Ce qui peut en être retourné :/);
    const sansCompte = chargerConversations("travail").find(({ id }) => id === "remboursement-sac-couchage");
    assert.ok(sansCompte);
    assert.match(faitsDeReference(sansCompte), /Aucune commande : le client n’en cite aucune qui soit la sienne, et il n’en a aucune au back-office\./);
    // Une question produit : les fiches du catalogue, comme Iris les reçoit
    const produit = chargerConversations("travail").find(({ id }) => id === "cartouches-rechaud");
    assert.ok(produit);
    assert.match(faitsDeReference(produit), /Les fiches du catalogue :\n.*Brasero/);
  });
});

describe("le calibrage du juge", () => {
  it("sans étiquette, dit quoi faire au lieu de juger", async () => {
    await assert.rejects(calibrerJuge({ etiquettes: [] }), /Aucune étiquette dans banc\/etiquettes\.json/);
  });
});
