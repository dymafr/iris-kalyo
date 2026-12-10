import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { creerClient, decrireIdentite } from "../src/client.ts";

// L’identité des machines, sans rien envoyer à GitHub ni à Anthropic : un faux
// GitHub donne des jetons d’identité, une fausse API les échange et compte des
// jetons
interface Requete {
  methode: string;
  chemin: string;
  parametres: Record<string, string>;
  corps: Record<string, unknown>;
  entetes: IncomingHttpHeaders;
}

async function demarrerFauxServeurs({ githubRefuse = false } = {}) {
  const requetes: Requete[] = [];
  let jwt = 0;
  let jeton = 0;
  const serveur = createServer(async (req, res) => {
    let texte = "";
    for await (const morceau of req) texte += morceau;
    const adresse = new URL(req.url ?? "/", "http://faux");
    requetes.push({ methode: req.method ?? "GET", chemin: adresse.pathname, parametres: Object.fromEntries(adresse.searchParams), corps: texte ? JSON.parse(texte) : {}, entetes: req.headers });
    const repondre = (valeur: unknown, statut = 200, entetes: Record<string, string> = {}) => {
      res.writeHead(statut, { "content-type": "application/json", ...entetes });
      res.end(JSON.stringify(valeur));
    };
    // Le point d’accès de GitHub qui donne au job ses jetons d’identité
    if (adresse.pathname === "/github/jeton") {
      if (githubRefuse) return repondre({ message: "Unable to get ACTIONS_ID_TOKEN_REQUEST_URL env variable" }, 403);
      return repondre({ value: `jwt-github-${++jwt}` });
    }
    // L’échange : un jeton court, qui expire dans 10 s, sous le seuil où le SDK
    // le renouvelle avant chaque requête
    if (adresse.pathname === "/v1/oauth/token") return repondre({ access_token: `sk-ant-oat01-faux-${++jeton}`, token_type: "Bearer", expires_in: 10 });
    if (adresse.pathname === "/v1/messages/count_tokens") return repondre({ input_tokens: 5 });
    repondre({ type: "error", error: { type: "not_found_error", message: adresse.pathname } }, 404);
  });
  await new Promise<void>((pret) => serveur.listen(0, "127.0.0.1", pret));
  const url = `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`;
  return { url, requetes, fermer: () => new Promise<void>((fin) => serveur.close(() => fin())) };
}

const FEDERATION = {
  ANTHROPIC_FEDERATION_RULE_ID: "fdrl_essai",
  ANTHROPIC_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000000",
  ANTHROPIC_SERVICE_ACCOUNT_ID: "svac_essai",
  ANTHROPIC_WORKSPACE_ID: "wrkspc_essai",
};
const github = (url: string) => ({ ACTIONS_ID_TOKEN_REQUEST_URL: `${url}/github/jeton?api-version=2.0`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "demande-factice" });
const compter = (client: ReturnType<typeof creerClient>) => client.messages.countTokens({ model: "claude-haiku-5-5", messages: [{ role: "user", content: "Bonjour" }] });

// Un poste vierge : ni clé, ni profil de ant auth login
const posteVierge = () => ({ PATH: process.env.PATH, HOME: mkdtempSync(join(tmpdir(), "iris-identite-")), ANTHROPIC_CONFIG_DIR: mkdtempSync(join(tmpdir(), "iris-identite-config-")) });

describe("creerClient", () => {
  it("dans GitHub Actions : un JWT neuf de GitHub à chaque échange, puis le jeton court en Bearer", async () => {
    const faux = await demarrerFauxServeurs();
    try {
      const client = creerClient({ baseURL: faux.url, maxRetries: 0 }, { ...github(faux.url), ...FEDERATION });
      await compter(client);
      await compter(client);
      const demandes = faux.requetes.filter(({ chemin }) => chemin === "/github/jeton");
      assert.equal(demandes.length, 2);
      for (const { parametres, entetes } of demandes) {
        assert.deepEqual(parametres, { "api-version": "2.0", audience: "https://api.anthropic.com" });
        assert.equal(entetes.authorization, "Bearer demande-factice");
      }
      const echanges = faux.requetes.filter(({ chemin }) => chemin === "/v1/oauth/token");
      assert.deepEqual(
        echanges.map(({ corps }) => corps),
        [1, 2].map((n) => ({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion: `jwt-github-${n}`,
          federation_rule_id: "fdrl_essai",
          organization_id: "00000000-0000-4000-8000-000000000000",
          service_account_id: "svac_essai",
          workspace_id: "wrkspc_essai",
        })),
      );
      const appels = faux.requetes.filter(({ chemin }) => chemin === "/v1/messages/count_tokens");
      assert.deepEqual(
        appels.map(({ entetes }) => entetes.authorization),
        ["Bearer sk-ant-oat01-faux-1", "Bearer sk-ant-oat01-faux-2"],
      );
      assert.ok(appels.every(({ entetes }) => entetes["x-api-key"] === undefined));
    } finally {
      await faux.fermer();
    }
  });

  it("refuse une clé laissée à côté des variables de fédération", () => {
    assert.throws(() => creerClient({}, { ...FEDERATION, ANTHROPIC_API_KEY: "sk-ant-api03-oubliee" }), /ANTHROPIC_API_KEY et les variables de fédération/);
    assert.throws(() => creerClient({}, { ...github("http://127.0.0.1:1"), ...FEDERATION, ANTHROPIC_AUTH_TOKEN: "jeton-oublie" }), /ANTHROPIC_AUTH_TOKEN et les variables de fédération/);
  });

  it("sans variables de fédération, ou avec un identifiant donné : new Anthropic(options), tel quel", async () => {
    const faux = await demarrerFauxServeurs();
    try {
      // Dans GitHub Actions mais sans règle : la clé du job, comme avant
      await compter(creerClient({ baseURL: faux.url, apiKey: "sk-ant-api03-factice", maxRetries: 0 }, github(faux.url)));
      // Une clé donnée par le code passe avant tout, fédération comprise
      await compter(creerClient({ baseURL: faux.url, apiKey: "sk-ant-api03-factice", maxRetries: 0 }, { ...github(faux.url), ...FEDERATION, ANTHROPIC_API_KEY: "ignoree" }));
      assert.deepEqual(
        faux.requetes.map(({ chemin, entetes }) => `${chemin} ${entetes.authorization}`),
        ["/v1/messages/count_tokens Bearer sk-ant-api03-factice", "/v1/messages/count_tokens Bearer sk-ant-api03-factice"],
      );
      assert.equal(creerClient({ baseURL: faux.url, timeout: 1234 }, {}).timeout, 1234);
    } finally {
      await faux.fermer();
    }
  });

  it("GitHub refuse le jeton d’identité : l’erreur dit quelle permission manque", async () => {
    const faux = await demarrerFauxServeurs({ githubRefuse: true });
    try {
      await assert.rejects(compter(creerClient({ baseURL: faux.url, maxRetries: 0 }, { ...github(faux.url), ...FEDERATION })), /id-token: write/);
    } finally {
      await faux.fermer();
    }
  });

  it("decrireIdentite ne montre aucun secret", () => {
    const lignes = (env: Record<string, string>) => decrireIdentite(env).join("\n");
    assert.match(lignes({ ...github("https://github.example"), ...FEDERATION }), /^Identité fédérée, par GitHub Actions[^]*règle fdrl_essai[^]*compte de service svac_essai/);
    assert.doesNotMatch(lignes({ ...github("https://github.example"), ...FEDERATION }), /demande-factice/);
    assert.doesNotMatch(lignes({ ANTHROPIC_API_KEY: "sk-ant-api03-secrete" }), /secrete/);
    assert.match(lignes({}), /ant auth login/);
  });
});

describe("npm run identite", () => {
  const lancer = (env: Record<string, string | undefined>) => promisify(execFile)("node_modules/.bin/tsx", ["src/identite.ts"], { env }).catch((erreur) => erreur);

  it("avec une clé, puis par la fédération : l’identité et sa preuve, sans secret", async () => {
    const faux = await demarrerFauxServeurs();
    try {
      const cle = await lancer({ ...posteVierge(), ANTHROPIC_BASE_URL: faux.url, ANTHROPIC_API_KEY: "sk-ant-api03-factice" });
      assert.match(cle.stdout, /^Clé d’API \(ANTHROPIC_API_KEY\)/);
      assert.match(cle.stdout, /^Identité acceptée : 5 jetons comptés\.$/m);
      assert.doesNotMatch(cle.stdout, /factice/);

      const federee = await lancer({ ...posteVierge(), ANTHROPIC_BASE_URL: faux.url, ...github(faux.url), ...FEDERATION });
      assert.match(federee.stdout, /^Identité fédérée, par GitHub Actions/);
      assert.match(federee.stdout, /^Identité acceptée/m);
      assert.doesNotMatch(federee.stdout + federee.stderr, /jwt-github|sk-ant-oat01|demande-factice/);
    } finally {
      await faux.fermer();
    }
  });

  it("une clé et la fédération ensemble : refusé, code de sortie 1, aucune requête", async () => {
    const faux = await demarrerFauxServeurs();
    try {
      const refus = await lancer({ ...posteVierge(), ANTHROPIC_BASE_URL: faux.url, ...github(faux.url), ...FEDERATION, ANTHROPIC_API_KEY: "sk-ant-api03-oubliee" });
      assert.equal(refus.code, 1);
      assert.match(refus.stderr, /^Identité refusée : ANTHROPIC_API_KEY et les variables de fédération/m);
      assert.equal(faux.requetes.length, 0);
    } finally {
      await faux.fermer();
    }
  });
});

describe("deploiement/remplacer-cle.sh", () => {
  // Le script, copié dans un dossier temporaire, avec un faux docker qui note
  // ses arguments et rejoue la vérification
  const preparer = (verification: "acceptee" | "refusee") => {
    const dossier = mkdtempSync(join(tmpdir(), "iris-cle-"));
    copyFileSync("deploiement/remplacer-cle.sh", join(dossier, "remplacer-cle.sh"));
    writeFileSync(join(dossier, ".env"), "MCP_KALYO_SHOP_HOTE=mcp.kalyo.example\nANTHROPIC_API_KEY=sk-ant-api03-ancienne\nDEPLOIEMENT_NUIT=depl_essai\n");
    chmodSync(join(dossier, ".env"), 0o600);
    const bin = join(dossier, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "docker"),
      `#!/bin/sh\necho "$*" >> "${join(dossier, "docker.log")}"\ncase "$*" in *exec*) ${verification === "acceptee" ? 'echo "Identité acceptée"' : 'echo "Identité refusée" >&2; exit 1'} ;; esac\n`,
    );
    chmodSync(join(bin, "docker"), 0o755);
    const lancer = (entree: string) => spawnSync("sh", [join(dossier, "remplacer-cle.sh")], { input: entree, encoding: "utf8", env: { PATH: `${bin}:${process.env.PATH}` } });
    const env = () => readFileSync(join(dossier, ".env"), "utf8");
    const docker = () => (existsSync(join(dossier, "docker.log")) ? readFileSync(join(dossier, "docker.log"), "utf8").trim().split("\n") : []);
    return { dossier, lancer, env, docker };
  };

  it("remplace la seule clé, garde .env en 600, relance le seul récepteur et vérifie", () => {
    const { dossier, lancer, env, docker } = preparer("acceptee");
    const resultat = lancer("sk-ant-api03-nouvelle\n");
    assert.equal(resultat.status, 0, resultat.stderr);
    assert.equal(env(), "MCP_KALYO_SHOP_HOTE=mcp.kalyo.example\nANTHROPIC_API_KEY=sk-ant-api03-nouvelle\nDEPLOIEMENT_NUIT=depl_essai\n");
    assert.equal(statSync(join(dossier, ".env")).mode & 0o777, 0o600);
    assert.deepEqual(docker(), ["compose up -d --no-deps recepteur", "compose exec -T recepteur npm run identite"]);
    assert.ok(!existsSync(join(dossier, ".env.precedent")));
    assert.doesNotMatch(resultat.stdout + resultat.stderr, /sk-ant-api03-(nouvelle|ancienne)/);
  });

  it("la nouvelle clé refusée : l’ancienne revient", () => {
    const { dossier, lancer, env, docker } = preparer("refusee");
    const resultat = lancer("sk-ant-api03-nouvelle\n");
    assert.equal(resultat.status, 1);
    assert.match(env(), /^ANTHROPIC_API_KEY=sk-ant-api03-ancienne$/m);
    assert.equal(statSync(join(dossier, ".env")).mode & 0o777, 0o600);
    assert.deepEqual(docker(), ["compose up -d --no-deps recepteur", "compose exec -T recepteur npm run identite", "compose up -d --no-deps recepteur"]);
  });

  it("refuse une clé Admin, une clé vide ou mal recopiée, sans toucher à rien", () => {
    for (const entree of ["sk-ant-admin01-factice\n", "\n", "sk-ant-api03 coupee\n", "ma-cle\n"]) {
      const { lancer, env, docker } = preparer("acceptee");
      assert.equal(lancer(entree).status, 1, entree);
      assert.match(env(), /^ANTHROPIC_API_KEY=sk-ant-api03-ancienne$/m);
      assert.deepEqual(docker(), []);
    }
  });
});

describe("la CI et les scripts", () => {
  const workflow = readFileSync(".github/workflows/identite.yml", "utf8");

  it("le workflow : jeton d’identité, déclencheurs, variables de fédération, aucune clé", () => {
    assert.match(workflow, /^permissions:\n {2}id-token: write\n {2}contents: read$/m);
    assert.match(workflow, /^on:\n {2}pull_request:\n {2}push:\n {4}branches: \["chapitre-\*"\]$/m);
    // Les formes des ID, pas leurs valeurs : elles changent quand les
    // ressources existent
    assert.match(workflow, /^ {6}ANTHROPIC_FEDERATION_RULE_ID: fdrl_\w+$/m);
    assert.match(workflow, /^ {6}ANTHROPIC_ORGANIZATION_ID: [\w-]+$/m);
    assert.match(workflow, /^ {6}ANTHROPIC_SERVICE_ACCOUNT_ID: svac_\w+$/m);
    assert.match(workflow, /^ {6}ANTHROPIC_WORKSPACE_ID: wrkspc_\w+$/m);
    assert.doesNotMatch(workflow, /sk-ant-|secrets\.|ANTHROPIC_API_KEY:|ANTHROPIC_AUTH_TOKEN:/);
    assert.match(workflow, /uses: actions\/checkout@v7\n/);
    assert.match(workflow, /uses: actions\/setup-node@v7\n {8}with:\n {10}node-version: 26\n/);
    assert.match(workflow, /- run: npm ci\n {6}- run: npm run identite\n$/);
  });

  it("l’étape qui s’arrête si une clé est définie, même vide", () => {
    const etape = workflow.match(/run: \|\n((?: {10}.*\n)+)/)?.[1]?.replace(/^ {10}/gm, "") ?? "";
    const lancer = (env: Record<string, string>) => spawnSync("sh", ["-c", etape], { env: { PATH: process.env.PATH, ...env } }).status;
    assert.equal(lancer({}), 0);
    assert.equal(lancer({ ANTHROPIC_API_KEY: "" }), 1);
    assert.equal(lancer({ ANTHROPIC_AUTH_TOKEN: "x" }), 1);
  });

  it("les scripts npm lisent .env s’il existe, et s’en passent en CI", () => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
    assert.ok(!Object.values(scripts).some((script) => script.includes("--env-file=")));
    assert.equal(scripts.identite, "tsx --env-file-if-exists=.env src/identite.ts");
  });
});
