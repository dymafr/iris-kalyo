import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { casInstables, comparer, resumeDeLaComparaison } from "../src/banc/comparer.ts";
import { ecrireResultat, lireResultat, type Resultat } from "../src/banc/resultats.ts";

// Deux résultats écrits à la main : la comparaison ne lit que leur forme
const configuration = {
  jeu: "travail",
  modeleTri: "claude-haiku-5-5",
  promptTri: "prompts/tri.md",
  empreintePromptTri: "aaaaaaaaaaaa",
  reponses: false,
  modeleReponse: null,
  juge: null,
  date: "2026-12-10T10:00:00.000Z",
  commit: "abc1234",
};
const cas = (id: string, conforme: boolean, ecarts: string[] = conforme ? [] : ["urgence"]) => ({ id, conforme, ecarts, cout: 0.0002, duree: 1500 });
const reference: Resultat = {
  type: "conversations",
  etiquette: "reference",
  configuration,
  cas: [cas("merci", true), cas("double-debit", false, ["urgence", "suite"]), cas("verre-fendu", true), cas("echange-taille", false, ["clarification"])],
  indicateurs: { triConforme: 0.5, suiteJuste: 0.75, urgenceHauteManquee: 1, reponseConforme: null },
  mesures: {},
};
const nouveauPrompt: Resultat = {
  ...reference,
  etiquette: "prompt-urgence",
  configuration: { ...configuration, promptTri: "prompts/tri-essai.md", empreintePromptTri: "bbbbbbbbbbbb", date: "2026-12-10T11:00:00.000Z" },
  cas: [cas("merci", true), cas("double-debit", true), cas("verre-fendu", false, ["intention"]), cas("echange-taille", false, ["clarification"])],
  indicateurs: { triConforme: 0.5, suiteJuste: 1, urgenceHauteManquee: 0, reponseConforme: null },
};

describe("comparer deux passages", () => {
  it("un seul réglage change : le prompt du tri, reconnu à son empreinte", () => {
    const comparaison = comparer(reference, nouveauPrompt);
    assert.deepEqual(comparaison.reglages, [{ cle: "empreintePromptTri", a: "aaaaaaaaaaaa", b: "bbbbbbbbbbbb" }]);
    assert.deepEqual(comparaison.avertissements, []);
  });

  it("les cas gagnés et perdus, avec leurs écarts", () => {
    const comparaison = comparer(reference, nouveauPrompt);
    assert.deepEqual(comparaison.gagnes, [{ id: "double-debit", ecarts: ["urgence", "suite"] }]);
    assert.deepEqual(comparaison.perdus, [{ id: "verre-fendu", ecarts: ["intention"] }]);
    const resume = resumeDeLaComparaison(comparaison, { a: "reference", b: "prompt-urgence" });
    assert.match(resume, /empreintePromptTri : aaaaaaaaaaaa → bbbbbbbbbbbb/);
    assert.match(resume, /Suites justes +75 % +100 % {3}\+25 pt/);
    assert.match(resume, /Urgences hautes manquées +1 +0 {3}-1/);
    assert.match(resume, /Tris conformes +50 % +50 % {3}=/);
    assert.match(resume, /Cas gagnés \(✗ → ✓\) :\n {2}double-debit {2}\(avant : urgence, suite\)/);
    assert.match(resume, /Conclusion : B gagne 1 cas et en perd 1 cas\./);
  });

  it("le commit n’est pas un réglage : le prompt changé dans un nouveau commit reste un seul changement", () => {
    const autreCommit = { ...nouveauPrompt, configuration: { ...nouveauPrompt.configuration, commit: "def5678" } };
    const comparaison = comparer(reference, autreCommit);
    assert.deepEqual(comparaison.reglages.map(({ cle }) => cle), ["empreintePromptTri"]);
    assert.deepEqual(comparaison.avertissements, []);
  });

  it("deux passages rejugés : le passage d’origine des réponses n’est pas un réglage", () => {
    const rejuge = (r: Resultat, source: string) => ({ ...r, configuration: { ...r.configuration, rejugeDe: source } });
    const comparaison = comparer(rejuge(reference, "reponses-bas"), rejuge(nouveauPrompt, "reponses-moyen"));
    assert.deepEqual(comparaison.reglages.map(({ cle }) => cle), ["empreintePromptTri"]);
  });

  it("deux réglages à la fois, ou deux jeux différents : un avertissement", () => {
    const deuxReglages = { ...nouveauPrompt, configuration: { ...nouveauPrompt.configuration, modeleTri: "claude-sonnet-5-5" } };
    assert.match(comparer(reference, deuxReglages).avertissements.join("\n"), /2 réglages changent à la fois : un changement à la fois/);
    const autreJeu = { ...reference, configuration: { ...configuration, jeu: "cache" } };
    assert.match(comparer(reference, autreJeu).avertissements.join("\n"), /Les jeux diffèrent/);
  });

  it("refuse de comparer des conversations à des réclamations", () => {
    assert.throws(() => comparer(reference, { ...reference, type: "reclamations" }), /On ne compare pas/);
  });

  it("le bruit : les cas qui changent d’un passage à l’autre, sans changement de réglage", () => {
    assert.deepEqual(casInstables([reference, nouveauPrompt, reference]), [
      { id: "double-debit", conformes: 1, passages: 3 },
      { id: "verre-fendu", conformes: 2, passages: 3 },
    ]);
  });
});

describe("les fichiers de résultats", () => {
  const dossier = mkdtempSync(join(tmpdir(), "banc-"));
  after(() => rmSync(dossier, { recursive: true, force: true }));

  it("un résultat se relit par son chemin ou par son étiquette", () => {
    const chemin = ecrireResultat(reference, dossier);
    assert.match(chemin, /\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-reference\.json$/);
    assert.deepEqual(lireResultat(chemin, dossier), reference);
    assert.deepEqual(lireResultat("reference", dossier), reference);
    assert.throws(() => lireResultat("inconnue", dossier), /Aucun résultat « inconnue »/);
  });
});
