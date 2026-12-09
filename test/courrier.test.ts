import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { consigneCourrier, DOSSIER_SKILL, lireSkill } from "../src/courrier.ts";
import { chargerDossier } from "../src/reclamations.ts";

// La Skill passe en revue comme le code : son en-tête, ses modèles et son
// script de vérification se testent sans rien appeler
const skill = readFileSync("skills/courrier-client/SKILL.md", "utf8").replace(/\r\n/g, "\n");
const [, entete = ""] = skill.match(/^---\n([\s\S]*?)\n---\n/) ?? [];
const champ = (nom: string) => entete.match(new RegExp(`^${nom}: (.+)$`, "m"))?.[1] ?? "";
const verifier = (boutique: string, texte: string) => {
  const fichier = join(mkdtempSync(join(tmpdir(), "courrier-")), "courrier.md");
  writeFileSync(fichier, texte);
  try {
    return { code: 0, sortie: execFileSync("python3", ["skills/courrier-client/scripts/verifier_courrier.py", boutique, fichier], { encoding: "utf8" }) };
  } catch (erreur) {
    const { status, stdout } = erreur as { status: number; stdout: string };
    return { code: status, sortie: stdout };
  }
};
const mentions = (boutique: string) =>
  readFileSync(`skills/courrier-client/modeles/${boutique}.md`, "utf8").split("## Mentions obligatoires")[1]!.split("\n").filter((ligne) => ligne.startsWith("- ")).map((ligne) => ligne.slice(2));

describe("la Skill du courrier client", () => {
  it("son en-tête respecte les règles du format", () => {
    assert.equal(champ("name"), "courrier-client");
    assert.match(champ("name"), /^[a-z0-9-]{1,64}$/);
    assert.ok(champ("description").length > 0 && champ("description").length <= 1024);
    assert.doesNotMatch(entete, /<[a-z]/i);
  });

  it("un modèle par boutique, chacun avec ses mentions obligatoires", () => {
    const boutiques = readdirSync("boutiques").filter((nom) => nom.endsWith(".json")).map((nom) => nom.replace(".json", "")).sort();
    assert.deepEqual(readdirSync("skills/courrier-client/modeles").map((nom) => nom.replace(".md", "")).sort(), boutiques);
    for (const boutique of boutiques) assert.equal(mentions(boutique).length, 3);
  });

  it("le script refuse un courrier sans ses mentions, et accepte le même avec", { skip: !python() && "python3 manque" }, () => {
    const corps = "Objet : votre commande KS-104950\n\nBonjour Monsieur Lefebvre,\n";
    const sans = verifier("atelier-lumen", corps);
    assert.equal(sans.code, 1);
    assert.match(sans.sortie, /3 mention\(s\) manquante\(s\)/);
    // Une mention coupée en deux lignes, avec une apostrophe droite, compte quand même
    const avec = verifier("atelier-lumen", `${corps}\n${mentions("atelier-lumen").join("\n").replace("d’accord sous", "d'accord\nsous")}\n`);
    assert.equal(avec.code, 0, avec.sortie);
  });

  it("le courrier lit sa Skill dans claude-lock.json, sur la version appliquée", () => {
    const dossier = mkdtempSync(join(tmpdir(), "verrou-"));
    const verrou = join(dossier, "claude-lock.json");
    writeFileSync(verrou, JSON.stringify({ version: 1, resources: { [DOSSIER_SKILL]: { kind: "skill", id: "skill_01Essai", version: "skver_01Essai" } } }));
    assert.deepEqual(lireSkill(verrou), { type: "custom", skill_id: "skill_01Essai", version: "skver_01Essai" });
    assert.throws(() => lireSkill(join(dossier, "absent.json")), /npm run skill:appliquer/);
  });

  it("la consigne nomme la boutique par son modèle, sans nommer la Skill", () => {
    const consigne = consigneCourrier(chargerDossier("KS-301536"), "Verdict : recevable");
    assert.match(consigne, /boutique thes-de-la-brume/);
    assert.match(consigne, /<decision>\nVerdict : recevable\n<\/decision>/);
    assert.doesNotMatch(consigne, /skill/i);
  });
});

function python(): boolean {
  try {
    execFileSync("python3", ["--version"]);
    return true;
  } catch {
    return false;
  }
}
