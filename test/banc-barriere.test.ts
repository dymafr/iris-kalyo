import "./environnement-banc.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { demarrerFausseApi, type RequeteRecue, type ReponseFausse } from "../src/fausse-api.ts";

// La barrière qualité, contre la fausse API : le tri de chaque conversation
// du jeu de travail est celui qu’on attend, sauf ce que le test casse. Le SDK lit son adresse au
// chargement des modules d’Iris : on la pose avant de les importer. Port à ce
// test : ni ceux du banc, ni ceux des autres tests.
const PORT_FAUSSE_API = 3296;
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${PORT_FAUSSE_API}`;
delete process.env.MCP_KALYO_SHOP_URL;
// Ces tests tournent aussi dans la CI : rien ne doit partir dans le résumé du job
delete process.env.GITHUB_STEP_SUMMARY;
const { chargerConversations, valeurs } = await import("../src/banc/jeu.ts");
const { passerLaBarriere, PLANCHERS } = await import("../src/banc/barriere.ts");

const travail = chargerConversations("travail");
const premierDuTravail = travail[0]?.id ?? "";
// Les cas que le test casse : une urgence haute sur une livraison (notée
// normale, elle n’irait plus au conseiller), un client qui ne cite pas de
// numéro, et des urgences basses notées normales (le tri devient faux, la
// suite reste juste)
const urgenceHaute = travail.find(({ attendu }) => attendu.urgence === "haute" && attendu.intention === "suivi_livraison")?.id;
const sansNumero = travail.find(({ attendu }) => attendu.numeroCommande === null)?.id;
const urgencesBasses = travail.filter(({ attendu }) => attendu.urgence === "basse").map(({ id }) => id);
const texte = (valeur: unknown) => (typeof valeur === "string" ? valeur : JSON.stringify(valeur));

// Ce que le test casse, d’un passage à l’autre
let casse: "rien" | "urgence" | "numero" | "erreur" = "rien";
let trisFaux = 0; // le nombre d’urgences basses notées normales

function repondre({ corps }: RequeteRecue): ReponseFausse {
  // Un comptage de jetons, s’il y en a un
  if (corps.max_tokens === undefined) return { message: { content: [], stop_reason: "end_turn" } };
  const dernier = texte(corps.messages.at(-1));
  const message = (dernier.match(/<dernier_message>\\n([\s\S]*?)\\n<\/dernier_message>/)?.[1] ?? JSON.parse(dernier).content) as string;
  const cas = travail.find((element) => element.message === message.replaceAll("\\n", "\n"));
  assert.ok(cas, `cas introuvable : ${message}`);
  const { attendu } = cas;
  if (casse === "erreur" && cas.id === premierDuTravail) {
    return { erreur: { statut: 400, type: "invalid_request_error", message: "requête refusée par le test" } };
  }
  const tri = {
    intention: valeurs(attendu.intention)[0],
    numeroCommande: attendu.numeroCommande,
    urgence: valeurs(attendu.urgence)[0],
    clarification: valeurs(attendu.clarification)[0] ? "Laquelle ?" : null,
    resume: cas.message,
  };
  if (casse === "urgence" && cas.id === urgenceHaute) tri.urgence = "normale";
  if (casse === "numero" && cas.id === sansNumero) tri.numeroCommande = "KS-010499";
  if (urgencesBasses.slice(0, trisFaux).includes(cas.id)) tri.urgence = "normale";
  return {
    message: { content: [{ type: "text", text: JSON.stringify(tri) }], stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 100 } },
  };
}

const api = await demarrerFausseApi(repondre, { port: PORT_FAUSSE_API, journal: () => {} });
after(() => api.fermer());

// Un passage de la barrière, son résumé et son résultat dans un dossier à lui
async function passage() {
  const dossier = mkdtempSync(join(tmpdir(), "barriere-"));
  const resume = join(dossier, "resume.md");
  const ecran: string[] = [];
  const code = await passerLaBarriere({ paralleles: 8, dossier, resume, afficher: (ligne) => ecran.push(ligne) });
  const [fichier] = readdirSync(dossier).filter((nom) => nom.endsWith("-barriere.json"));
  return {
    code,
    resume: readFileSync(resume, "utf8"),
    ecran: ecran.join("\n"),
    resultat: fichier ? JSON.parse(readFileSync(join(dossier, fichier), "utf8")) : undefined,
  };
}

describe("la barrière qualité", () => {
  beforeEach(() => {
    casse = "rien";
    trisFaux = 0;
  });

  it("les planchers : la référence de C18-L04 moins le bruit, et aucune erreur grave", () => {
    assert.equal(PLANCHERS.triConforme, 60 / 70);
    assert.equal(PLANCHERS.suiteJuste, 64 / 70);
    assert.equal(PLANCHERS.urgenceHauteManquee, 0);
  });

  it("tout est juste : code 0, sur le jeu de travail seul, et le résumé le dit", async () => {
    const { code, resume, ecran, resultat } = await passage();
    assert.equal(code, 0);
    assert.match(resume, /^## Banc d’essai : barrière franchie$/m);
    assert.match(resume, /^Jeu : travail \(70 conversations\)/m);
    assert.match(resume, /^\| ✓ \| Tris conformes \| 100 % \| au moins 86 % \| au moins 95 % \|$/m);
    assert.match(resume, /^\| ✓ \| Suites justes \| 100 % \| au moins 91 % \| au moins 95 % \|$/m);
    assert.match(resume, /^\| ✓ \| Urgences hautes manquées \| 0 \| aucune \| aucune \|$/m);
    assert.match(resume, /^\| ✓ \| Cas en erreur \| 0 \| aucun \| aucun \|$/m);
    assert.match(ecran, /^Barrière franchie : le résumé est sur la page du job\.$/m);
    assert.equal(resultat.type, "conversations");
    assert.equal(resultat.cas.length, 70);
    assert.ok(resultat.cas.every(({ jeu }: { jeu: string }) => jeu === "travail"));
    assert.equal(resultat.indicateurs.triConforme, 1);
  });

  it("au plancher, sous l’objectif : code 0, l’objectif est dit pas atteint", async () => {
    trisFaux = 10;
    const { code, resume, resultat } = await passage();
    assert.equal(resultat.indicateurs.triConforme, 60 / 70);
    assert.equal(code, 0);
    assert.match(resume, /^\| ✓ \| Tris conformes \| 86 % \| au moins 86 % \| au moins 95 % \(pas atteint\) \|$/m);
  });

  it("un tri de moins que le plancher : code 1", async () => {
    trisFaux = 11;
    const { code, resume } = await passage();
    assert.equal(code, 1);
    assert.match(resume, /^## Banc d’essai : barrière refusée$/m);
    assert.match(resume, /^\| ✗ \| Tris conformes \| 84 % \| au moins 86 % \| au moins 95 % \(pas atteint\) \|$/m);
  });

  it("une urgence haute manquée : code 1, le cas est nommé grave", async () => {
    casse = "urgence";
    const { code, resume } = await passage();
    assert.equal(code, 1);
    assert.match(resume, /^\| ✗ \| Urgences hautes manquées \| 1 \| aucune \| aucune \(pas atteint\) \|$/m);
    assert.match(resume, new RegExp(`^- \`${urgenceHaute}\` : urgence, suite \\*\\*\\(grave\\)\\*\\*$`, "m"));
  });

  it("une erreur grave sans indicateur, un numéro inventé : code 1", async () => {
    casse = "numero";
    const { code, resume } = await passage();
    assert.equal(code, 1);
    assert.match(resume, /^\| ✗ \| Numéros de commande inventés \| 1 \| aucun \| aucun \(pas atteint\) \|$/m);
  });

  it("un cas en erreur : code 1, et le cas est nommé avec son erreur", async () => {
    casse = "erreur";
    const { code, resume } = await passage();
    assert.equal(code, 1);
    assert.match(resume, /^\| ✗ \| Cas en erreur \| 1 \| aucun \| aucun \(pas atteint\) \|$/m);
    assert.match(resume, new RegExp(`^- \`${premierDuTravail}\` : erreur : .*requête refusée par le test`, "m"));
  });

  it("sans résumé de job, le résumé s’affiche à l’écran", async () => {
    const dossier = mkdtempSync(join(tmpdir(), "barriere-"));
    const ecran: string[] = [];
    const code = await passerLaBarriere({ paralleles: 8, dossier, afficher: (ligne) => ecran.push(ligne) });
    assert.equal(code, 0);
    assert.match(ecran.join("\n"), /^## Banc d’essai : barrière franchie$/m);
    assert.match(ecran.join("\n"), /^Résultat : `.*-barriere\.json`$/m);
  });
});

describe("le workflow de la barrière", () => {
  const workflow = readFileSync(".github/workflows/banc-d-essai.yml", "utf8");
  const CHEMINS = ["prompts/**", "src/**", "agents/**", "banc/**", "boutiques/**", "package*.json"];
  const chemins = (bloc: string | undefined) => [...(bloc ?? "").matchAll(/^ {6}- "(.+)"$/gm)].map(([, chemin]) => chemin);

  it("un jeton d’identité, aucune clé d’API ni secret", () => {
    assert.match(workflow, /^permissions:\n {2}id-token: write\n {2}contents: read$/m);
    assert.doesNotMatch(workflow, /sk-ant-|secrets\.|ANTHROPIC_API_KEY:|ANTHROPIC_AUTH_TOKEN:/);
    assert.match(workflow, /- name: Aucune clé d’API\n/);
    for (const variable of ["ANTHROPIC_FEDERATION_RULE_ID", "ANTHROPIC_ORGANIZATION_ID", "ANTHROPIC_SERVICE_ACCOUNT_ID", "ANTHROPIC_WORKSPACE_ID"]) {
      assert.match(workflow, new RegExp(`^ {10}${variable}: \\S+$`, "m"), variable);
    }
  });

  it("des chemins sur pull_request et sur push, des branches de chapitre pour push", () => {
    const pullRequest = workflow.match(/^ {2}pull_request:\n {4}paths:\n((?: {6}- .*\n)+)/m)?.[1];
    const push = workflow.match(/^ {2}push:\n {4}branches: \["chapitre-\*"\]\n {4}paths:\n((?: {6}- .*\n)+)/m)?.[1];
    assert.deepEqual(chemins(pullRequest), CHEMINS);
    assert.deepEqual(chemins(push), CHEMINS);
    assert.doesNotMatch(workflow, /workflow_dispatch/);
  });

  it("les tests, puis la barrière, puis son résultat en artefact, même refusée", () => {
    assert.match(workflow, /uses: actions\/setup-node@v7\n {8}with:\n {10}node-version: 26\n/);
    assert.match(workflow, /- run: npm ci\n {6}- run: npm run typecheck\n {6}- run: npm test\n/);
    assert.match(workflow, /run: npm run banc -- barriere\n/);
    assert.match(workflow, /uses: actions\/upload-artifact@v7\n {8}if: \$\{\{ !cancelled\(\) \}\}\n {8}with:\n {10}name: banc-d-essai\n {10}path: banc\/resultats\/\n/);
  });
});
