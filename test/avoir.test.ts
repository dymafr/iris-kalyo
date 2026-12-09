import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { consigneAvoir, preparerAvoir } from "../src/avoir.ts";
import { chargerDossier } from "../src/reclamations.ts";
import { fichiersRendus, resumerAction, SKILL_PDF } from "../src/skills.ts";

describe("l’avoir en PDF", () => {
  const avoir = preparerAvoir(chargerDossier("KS-104950"), ["AL-SIL-01"], "Applique arrivée fêlée");

  it("les montants viennent du back-office, calculés par le code", () => {
    assert.equal(avoir.numero, "AV-KS-104950");
    assert.equal(avoir.boutique, "Atelier Lumen");
    assert.deepEqual(avoir.lignes.map(({ ref, total }) => [ref, total]), [["AL-SIL-01", "95,00 €"]]);
    assert.equal(avoir.totalTTC, "95,00 €");
    assert.equal(preparerAvoir(chargerDossier("KS-104950"), ["AL-SIL-01", "AL-AMP-E14"], "").totalTTC, "114,80 €");
  });

  it("un article hors de la commande est refusé", () => {
    assert.throws(() => preparerAvoir(chargerDossier("KS-104950"), ["TB-SEN-100B"], ""), /n’est pas dans la commande KS-104950/);
  });

  it("la consigne donne les données, le nom du fichier et $OUTPUT_DIR, sans nommer la Skill", () => {
    const consigne = consigneAvoir(avoir);
    assert.ok(consigne.includes('"totalTTC": "95,00 €"'));
    assert.match(consigne, /avoir-KS-104950\.pdf, copie-le dans \$OUTPUT_DIR/);
    assert.doesNotMatch(consigne, /skill/i);
  });

  it("la Skill pdf d’Anthropic est épinglée sur une date", () => {
    assert.deepEqual(SKILL_PDF, { type: "anthropic", skill_id: "pdf", version: "20261201" });
  });

  it("les fichiers rendus se lisent dans le résultat de la commande Bash", () => {
    const contenu = [
      { type: "server_tool_use", id: "srvtoolu_1", name: "text_editor_code_execution", input: { command: "view", path: "/skills/pdf/SKILL.md" } },
      {
        type: "bash_code_execution_tool_result",
        tool_use_id: "srvtoolu_2",
        content: { type: "bash_code_execution_result", stdout: "avoir-KS-104950.pdf\n", stderr: "", return_code: 0, content: [{ type: "bash_code_execution_output", file_id: "file_011" }] },
      },
    ] as unknown as Anthropic.ContentBlock[];
    assert.deepEqual(fichiersRendus(contenu), ["file_011"]);
    assert.equal(resumerAction(contenu[0] as Anthropic.ServerToolUseBlock), "[conteneur : view /skills/pdf/SKILL.md]");
  });
});
