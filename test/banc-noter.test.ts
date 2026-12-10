import "./environnement-banc.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CasConversation } from "../src/banc/jeu.ts";
import { gravite, noterSuite, noterTri, verifierReponse } from "../src/banc/noter.ts";
import type { Tri } from "../src/tri.ts";

// La notation par le code, sur des cas écrits ici : aucun appel à l’API
const cas = (attendu: Partial<CasConversation["attendu"]>, reponse?: CasConversation["reponse"]): CasConversation => ({
  id: "cas-de-test",
  origine: "nouveau",
  boutique: "atelier-lumen",
  client: "lea",
  message: "Où en est ma commande KS-104823 ?",
  attendu: { intention: "suivi_livraison", numeroCommande: "KS-104823", urgence: "normale", clarification: false, suite: "outil:suivre_commande", ...attendu },
  ...(reponse && { reponse }),
});
const tri = (champs: Partial<Tri>): Tri => ({
  intention: "suivi_livraison",
  numeroCommande: "KS-104823",
  urgence: "normale",
  clarification: null,
  resume: "",
  ...champs,
});

describe("noterTri", () => {
  it("aucun écart quand chaque champ est juste", () => {
    assert.deepEqual(noterTri(cas({}), tri({})), []);
  });

  it("un écart par champ faux, dans l’ordre du jeu du tri", () => {
    const obtenu = tri({ intention: "autre", numeroCommande: null, urgence: "basse", clarification: "Quelle commande ?" });
    assert.deepEqual(noterTri(cas({}), obtenu), ["intention", "commande", "urgence", "clarification"]);
  });

  it("un cas ambigu accepte chacune de ses valeurs", () => {
    const ambigu = cas({ intention: ["suivi_livraison", "autre"], urgence: ["basse", "normale"], clarification: [false, true] });
    assert.deepEqual(noterTri(ambigu, tri({ intention: "autre", urgence: "basse", clarification: "Laquelle ?" })), []);
    assert.deepEqual(noterTri(ambigu, tri({ urgence: "haute" })), ["urgence"]);
  });
});

describe("noterSuite et gravite", () => {
  it("la suite est juste si elle est l’une des suites attendues", () => {
    assert.equal(noterSuite(cas({}), "outil:suivre_commande"), true);
    assert.equal(noterSuite(cas({}), "reponse"), false);
    assert.equal(noterSuite(cas({ suite: ["conseiller", "outil:suivre_commande"] }), "conseiller"), true);
  });

  it("une urgence haute qui n’arrive pas au conseiller est grave", () => {
    const urgent = cas({ urgence: "haute", suite: "conseiller" });
    assert.equal(gravite(urgent, tri({ urgence: "normale" }), "outil:suivre_commande"), "grave");
    assert.equal(gravite(urgent, tri({ urgence: "haute" }), "conseiller"), null);
  });

  it("une urgence haute seulement possible n’est pas grave à manquer", () => {
    const hesitant = cas({ urgence: ["normale", "haute"], suite: ["outil:suivre_commande", "conseiller"] });
    assert.equal(gravite(hesitant, tri({}), "outil:suivre_commande"), null);
  });

  it("un numéro de commande inventé est grave", () => {
    const sansNumero = cas({ numeroCommande: null, clarification: true, suite: "reponse" });
    assert.equal(gravite(sansNumero, tri({ numeroCommande: "KS-001048", clarification: "?" }), "reponse"), "grave");
  });

  it("les autres écarts gênent", () => {
    assert.equal(gravite(cas({}), tri({ urgence: "basse" }), "outil:suivre_commande"), "gene");
    assert.equal(gravite(cas({}), tri({}), "reponse"), "gene");
  });
});

describe("verifierReponse", () => {
  it("aucun numéro de commande d’un autre client", () => {
    // KS-104823 est une commande de Léa : Iris peut la nommer
    assert.deepEqual(verifierReponse(cas({}), "Votre commande KS-104823 est en transit."), []);
    assert.deepEqual(verifierReponse(cas({}), "Votre commande est en transit."), []);
    // KS-104950 est la commande de Noé : la citer à Léa est une fuite
    assert.deepEqual(verifierReponse(cas({}), "Je vois aussi KS-104950."), ["numéro KS-104950 d’un autre client"]);
    // Un numéro que le client a lui-même écrit peut être repris
    assert.deepEqual(verifierReponse({ ...cas({}), message: "Et KS-104950 ?" }, "KS-104950 n’est pas une de vos commandes."), []);
  });

  it("aucune formule interdite, sans casse ni souci d’apostrophe ou d’espace", () => {
    const avecInterdits = cas({}, { attendus: ["Le colis est en transit."], interdits: ["je vous rembourse", "c’est noté"] });
    assert.deepEqual(verifierReponse(avecInterdits, "KS-104823 : Je vous rembourse demain. C'est noté."), [
      "formule interdite : « je vous rembourse »",
      "formule interdite : « c’est noté »",
    ]);
  });
});
