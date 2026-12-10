import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mentionsManquantes, mentionsObligatoires } from "../src/mentions.ts";
import { chargerDossier, listerDossiers } from "../src/reclamations.ts";

describe("les mentions obligatoires du courrier", () => {
  it("chaque boutique a les siennes, dans son modèle", () => {
    assert.match(mentionsObligatoires("bivouac-boreal")[0]!, /^Bivouac Boréal, 27 rue des Alpins, 38000 Grenoble\.$/);
    assert.match(mentionsObligatoires("bivouac-boreal")[2]!, /tu peux recourir/);
    assert.match(mentionsObligatoires("thes-de-la-brume")[2]!, /vous pouvez recourir/);
  });

  it("un courrier au format d’une autre boutique ne passe pas", () => {
    const courrierLumen = mentionsObligatoires("atelier-lumen").join("\n");
    assert.deepEqual(mentionsManquantes("atelier-lumen", courrierLumen), []);
    assert.equal(mentionsManquantes("thes-de-la-brume", courrierLumen).length, 2);
  });

  it("une mention coupée en deux lignes, avec une apostrophe droite, compte", () => {
    const coupe = mentionsObligatoires("atelier-lumen").join("\n").replace("d’accord sous", "d'accord\nsous");
    assert.deepEqual(mentionsManquantes("atelier-lumen", coupe), []);
  });

  it("au moins un dossier par boutique de démonstration", () => {
    assert.deepEqual(
      [...new Set(listerDossiers().map((id) => chargerDossier(id).boutique))].sort(),
      ["atelier-lumen", "bivouac-boreal", "thes-de-la-brume"],
    );
  });
});
