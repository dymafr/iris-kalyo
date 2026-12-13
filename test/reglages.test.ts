import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { maxTokensPour, REGLAGES, reglageDe } from "../src/reglages.ts";

// Les réglages d’Iris par étape (src/reglages.ts) : le réglage nommé, puis
// chaque variable qui le change, vérifiés avant tout appel
describe("les réglages d’Iris", () => {
  test("sans variable : le réglage économique, celui d’Iris jusqu’ici", () => {
    assert.deepEqual(reglageDe({}), { modeleTri: "claude-haiku-5-5", effortTri: "low", modeleReponse: "claude-opus-5-5", effortReponse: "low" });
    assert.deepEqual(reglageDe({}), REGLAGES.economique);
    assert.deepEqual(reglageDe({ IRIS_REGLAGE: "", IRIS_EFFORT_TRI: "" }), REGLAGES.economique);
  });

  test("IRIS_REGLAGE=qualite : le tri sur Claude Opus 5.5 en effort élevé, les réponses en effort bas", () => {
    assert.deepEqual(reglageDe({ IRIS_REGLAGE: "qualite" }), { modeleTri: "claude-opus-5-5", effortTri: "high", modeleReponse: "claude-opus-5-5", effortReponse: "low" });
  });

  test("chaque variable change une seule valeur du réglage", () => {
    assert.deepEqual(reglageDe({ IRIS_MODELE_TRI: "claude-sonnet-5-5" }), { ...REGLAGES.economique, modeleTri: "claude-sonnet-5-5" });
    assert.deepEqual(reglageDe({ IRIS_REGLAGE: "qualite", IRIS_EFFORT_TRI: "low" }), { ...REGLAGES.qualite, effortTri: "low" });
    assert.deepEqual(reglageDe({ IRIS_EFFORT: "high" }), { ...REGLAGES.economique, effortReponse: "high" });
  });

  test("un réglage, un effort ou un modèle inconnu s’arrête avant tout appel", () => {
    assert.throws(() => reglageDe({ IRIS_REGLAGE: "premium" }), /IRIS_REGLAGE : economique ou qualite, pas « premium »/);
    assert.throws(() => reglageDe({ IRIS_EFFORT_TRI: "haut" }), /IRIS_EFFORT_TRI : low, medium, high, xhigh, max, pas « haut »/);
    assert.throws(() => reglageDe({ IRIS_MODELE_REPONSE: "claude-inconnu" }), /Prix inconnu pour le modèle claude-inconnu/);
  });

  test("au-dessus de l’effort bas, de la marge pour la réflexion", () => {
    assert.equal(maxTokensPour("low", 2000), 2000);
    assert.equal(maxTokensPour("high", 2000), 16_000);
    assert.equal(maxTokensPour("max", 4000), 16_000);
  });
});
