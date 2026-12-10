import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { decrireSeuil, type Indicateur, respecte, SEUILS } from "../src/banc/criteres.ts";

// Les critères de réussite : les seuils du code et ceux de banc/criteres.md
// disent la même chose
describe("les critères de réussite", () => {
  const indicateurs = Object.keys(SEUILS) as Indicateur[];

  it("chaque seuil est une part, entre 0 et 1", () => {
    for (const indicateur of indicateurs) {
      const seuil = SEUILS[indicateur];
      assert.ok(seuil >= 0 && seuil <= 1, `${indicateur} : ${seuil}`);
    }
  });

  it("chaque seuil du code figure dans banc/criteres.md, avec la même valeur", () => {
    const criteres = readFileSync("banc/criteres.md", "utf8");
    for (const indicateur of indicateurs) {
      assert.ok(criteres.includes(`\`${indicateur}\` : ${decrireSeuil(indicateur)}`), `${indicateur} : ${decrireSeuil(indicateur)}`);
    }
  });

  it("un plancher se dépasse, le plafond des urgences manquées ne se dépasse pas", () => {
    assert.equal(respecte("triConforme", 0.96), true);
    assert.equal(respecte("triConforme", 0.95), true);
    assert.equal(respecte("triConforme", 0.94), false);
    assert.equal(respecte("urgenceHauteManquee", 0), true);
    assert.equal(respecte("urgenceHauteManquee", 1), false);
    assert.equal(decrireSeuil("suiteJuste"), "au moins 95 %");
    assert.equal(decrireSeuil("urgenceHauteManquee"), "aucune");
  });
});
