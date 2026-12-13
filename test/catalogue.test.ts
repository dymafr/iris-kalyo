import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { chargerConversations } from "../src/banc/jeu.ts";
import { chercherProduits, dernierEchange } from "../src/catalogue.ts";

// La recherche du catalogue sur la conversation (C20-L07) : une relance qui ne
// nomme pas le produit le retrouve dans le dernier échange ; un message plus
// ancien ne compte pas
describe("la recherche du catalogue", () => {
  const noms = (question: string, precedents: { content: string }[] = []) =>
    chercherProduits("bivouac-boreal", question, 5, dernierEchange(precedents)).map(({ nom }) => nom);

  test("relance-adaptateur-duo : le produit du dernier échange revient en tête", () => {
    const cas = chargerConversations("travail").find(({ id }) => id === "relance-adaptateur-duo");
    assert.ok(cas?.contexte);
    // Sans le contexte, la question ne parle que de cartouches à percer
    assert.ok(!noms(cas.message).includes("Réchaud Brasero Duo"));
    assert.equal(noms(cas.message, cas.contexte)[0], "Réchaud Brasero Duo");
  });

  test("un message plus ancien que le dernier échange ne pollue pas la recherche", () => {
    const conversation = [
      { content: "Vous avez une tente quatre saisons ?" },
      { content: "La tente Combe est une tente quatre saisons." },
      { content: "Merci, et pour cuisiner ?" },
      { content: "Le Réchaud Brasero fonctionne avec les cartouches à visser." },
    ];
    const trouves = noms("Il pèse combien ?", conversation);
    assert.equal(trouves[0], "Réchaud Brasero");
    assert.ok(trouves.every((nom) => !/tente/i.test(nom)), trouves.join(", "));
  });

  test("une question qui nomme le produit garde les mêmes fiches, quel que soit l’échange d’avant", () => {
    const question = "Votre réchaud Brasero, il marche avec des cartouches à visser ou à percer ?";
    const avant = [{ content: "Vous avez une tente quatre saisons ?" }, { content: "La tente Combe est une tente quatre saisons." }];
    assert.deepEqual(noms(question, avant), noms(question));
  });

  test("le dernier échange : les deux derniers messages seulement", () => {
    assert.equal(dernierEchange([{ content: "a" }, { content: "b" }, { content: "c" }]), "b\nc");
    assert.equal(dernierEchange([]), "");
  });
});
