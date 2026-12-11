import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { budgetDeReclamation, chargerBoutique, listerBoutiques, outilsPermis, verifierBoutique } from "../src/boutiques.ts";
import { connecteurMcp } from "../src/outils-mcp.ts";
import { limiteursParBoutique } from "../src/plafonds.ts";

// Une copie de ce qu’il faut pour vérifier les boutiques : leurs fichiers, leurs
// documents, les modèles du courrier et la base du back-office
function copie(): string {
  const racine = mkdtempSync(join(tmpdir(), "iris-boutiques-"));
  for (const dossier of ["boutiques", "skills/courrier-client/modeles", "kalyo-shop/base"]) cpSync(dossier, join(racine, dossier), { recursive: true });
  return racine;
}
const modifier = (racine: string, slug: string, changement: (config: Record<string, unknown>) => void) => {
  const fichier = join(racine, "boutiques", `${slug}.json`);
  const config = JSON.parse(readFileSync(fichier, "utf8"));
  changement(config);
  writeFileSync(fichier, JSON.stringify(config));
};

describe("la configuration des boutiques", () => {
  it("chaque boutique du dossier est prête, la papeterie comprise, sans une ligne de code", () => {
    assert.ok(listerBoutiques().includes("papeterie-mirabelle"));
    for (const slug of listerBoutiques()) assert.deepEqual(verifierBoutique(slug), [], slug);
    const papeterie = chargerBoutique("papeterie-mirabelle");
    assert.equal(papeterie.tutoiement, true);
    assert.equal(papeterie.plafonds.messagesParMinute, 4);
    assert.equal(budgetDeReclamation(papeterie), 50);
  });

  it("un champ inconnu est refusé, pas ignoré", () => {
    const racine = copie();
    modifier(racine, "atelier-lumen", (config) => (config.tutoyement = true));
    assert.throws(() => chargerBoutique("atelier-lumen", racine), /tutoyement/);
    assert.match(verifierBoutique("atelier-lumen", racine).join("\n"), /tutoyement/);
  });

  it("un outil inconnu, ou un plafond hors bornes, est refusé", () => {
    const racine = copie();
    modifier(racine, "bivouac-boreal", (config) => {
      config.outils = ["lire_commande", "rembourser"];
      (config.plafonds as Record<string, unknown>).messagesParMinute = 0;
    });
    const manques = verifierBoutique("bivouac-boreal", racine).join("\n");
    assert.match(manques, /^outils\.1 : /m);
    assert.match(manques, /^plafonds\.messagesParMinute : /m);
  });

  it("un document, le modèle du courrier ou la place dans le back-office qui manque est nommé", () => {
    const racine = copie();
    rmSync(join(racine, "boutiques/thes-de-la-brume/grille.md"));
    rmSync(join(racine, "skills/courrier-client/modeles/thes-de-la-brume.md"));
    rmSync(join(racine, "kalyo-shop/base/thes-de-la-brume.json"));
    assert.deepEqual(verifierBoutique("thes-de-la-brume", racine), [
      "document absent : boutiques/thes-de-la-brume/grille.md",
      "modèle de courrier absent : skills/courrier-client/modeles/thes-de-la-brume.md",
      "absente du back-office : kalyo-shop/base/thes-de-la-brume.json",
    ]);
  });

  it("le modèle du courrier porte le nom que cherche la Skill", () => {
    const racine = copie();
    modifier(racine, "atelier-lumen", (config) => ((config.courrier as { modele: string }).modele = "lumen.md"));
    assert.match(verifierBoutique("atelier-lumen", racine).join("\n"), /lumen\.md, la Skill attend atelier-lumen\.md/);
  });

  it("un modèle de courrier sans ses mentions obligatoires est refusé", () => {
    const racine = copie();
    mkdirSync(join(racine, "skills/courrier-client/modeles"), { recursive: true });
    writeFileSync(join(racine, "skills/courrier-client/modeles/atelier-lumen.md"), "# Atelier Lumen\n");
    assert.deepEqual(verifierBoutique("atelier-lumen", racine), ["modèle de courrier sans « ## Mentions obligatoires » : atelier-lumen.md"]);
  });
});

describe("ce que le code lit des boutiques", () => {
  it("seuls les outils de la boutique sont proposés", () => {
    const papeterie = chargerBoutique("papeterie-mirabelle");
    const proposes = outilsPermis(papeterie, [{ name: "lire_commande" }, { name: "web_search" }, { name: "code_execution" }]);
    assert.deepEqual(proposes.map((outil) => outil.name), ["lire_commande"]);
  });

  it("le connecteur MCP coupe les outils que la boutique ne liste pas", () => {
    // Le jeton du connecteur se signe avec ce secret
    process.env.MCP_KALYO_SHOP_SECRET ??= "secret-de-test";
    const { toolset } = connecteurMcp({ boutique: "papeterie-mirabelle", client: "albane" }, "https://mcp.exemple.test/mcp", ["lire_commande", "suivre_commande"]);
    assert.deepEqual(toolset.default_config, { enabled: false });
    assert.deepEqual(Object.keys(toolset.configs ?? {}), ["lire_commande", "suivre_commande"]);
  });

  it("chaque boutique a son rythme de messages", () => {
    let instant = 0;
    const rythmes: Record<string, number> = { "papeterie-mirabelle": 4, "atelier-lumen": 6 };
    const limiter = limiteursParBoutique((boutique) => rythmes[boutique]!, () => instant);
    const accepte = (boutique: string) => limiter(boutique, "lea").accepte;
    assert.deepEqual([1, 2, 3, 4, 5].map(() => accepte("papeterie-mirabelle")), [true, true, true, true, false]);
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(() => accepte("atelier-lumen")), [true, true, true, true, true, true, false]);
    instant = 60_000;
    assert.equal(accepte("papeterie-mirabelle"), true);
  });
});
