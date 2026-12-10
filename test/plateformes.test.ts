import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { AnthropicAws } from "@anthropic-ai/aws-sdk";
import { AnthropicGoogleCloud } from "@anthropic-ai/google-cloud-sdk";
import { OAuth2Client } from "google-auth-library";
import { creerClient } from "../src/client.ts";
import { BETA_MCP } from "../src/outils-mcp.ts";
import { bilan, clientComplet, identifiantsManquants, modeleSur, PLATEFORMES, PLATEFORMES_CONNUES, tableauDesPertes, USAGES_D_IRIS } from "../src/plateformes.ts";
import { premiereRequete } from "../src/premiere-requete.ts";

// Les clients des plateformes contre un faux point d’accès local, avec des
// identifiants factices : rien ne part chez AWS, Google, Microsoft ni Anthropic
interface Requete {
  chemin: string;
  corps: Record<string, unknown>;
  entetes: IncomingHttpHeaders;
}

async function demarrerFauxCloud() {
  const requetes: Requete[] = [];
  const serveur = createServer(async (req, res) => {
    let texte = "";
    for await (const morceau of req) texte += morceau;
    requetes.push({ chemin: req.url ?? "/", corps: texte ? JSON.parse(texte) : {}, entetes: req.headers });
    res.writeHead(200, { "content-type": "application/json" });
    // Un comptage, ou une réponse d’un jeton
    if (/count[-_]tokens/.test(req.url ?? "")) return res.end(JSON.stringify({ input_tokens: 5 }));
    res.end(
      JSON.stringify({ id: "msg_faux", type: "message", role: "assistant", model: "faux", content: [{ type: "text", text: "B" }], stop_reason: "max_tokens", stop_sequence: null, usage: { input_tokens: 9, output_tokens: 1 } }),
    );
  });
  await new Promise<void>((pret) => serveur.listen(0, "127.0.0.1", pret));
  const url = `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`;
  return { url, requetes, fermer: () => new Promise<void>((fin) => serveur.close(() => fin())) };
}

// Un client Google qui a déjà son jeton : il ne demande rien à Google
const authGoogle = () => {
  const client = new OAuth2Client();
  client.setCredentials({ access_token: "jeton-google-factice" });
  return client;
};

describe("la première requête sur chaque plateforme", () => {
  const cas = [
    {
      plateforme: "aws",
      env: (url: string) => ({ ANTHROPIC_AWS_BASE_URL: url, AWS_REGION: "eu-west-3", ANTHROPIC_AWS_WORKSPACE_ID: "wrkspc_aws", ANTHROPIC_AWS_API_KEY: "cle-aws-factice" }),
      chemin: "/v1/messages/count_tokens",
      entetes: { authorization: "Bearer cle-aws-factice", "anthropic-workspace-id": "wrkspc_aws" },
      modele: "claude-haiku-5-5",
      resultat: "5 jetons comptés par claude-haiku-5-5",
    },
    {
      plateforme: "bedrock",
      env: (url: string) => ({ ANTHROPIC_BEDROCK_MANTLE_BASE_URL: `${url}/anthropic`, AWS_REGION: "eu-west-3", AWS_BEARER_TOKEN_BEDROCK: "jeton-bedrock-factice" }),
      chemin: "/anthropic/v1/messages/count_tokens",
      entetes: { authorization: "Bearer jeton-bedrock-factice" },
      modele: "anthropic.claude-haiku-5-5",
      resultat: "5 jetons comptés par anthropic.claude-haiku-5-5",
    },
    {
      // Pas de comptage dans le client : une réponse d’un jeton. Le modèle va
      // dans le chemin, la version dans le corps
      plateforme: "bedrock-runtime",
      env: (url: string) => ({ ANTHROPIC_BEDROCK_BASE_URL: url, AWS_REGION: "eu-west-3", AWS_BEARER_TOKEN_BEDROCK: "jeton-bedrock-factice" }),
      chemin: "/model/global.anthropic.claude-haiku-5-5/invoke",
      entetes: { authorization: "Bearer jeton-bedrock-factice" },
      modele: undefined,
      resultat: "9 jetons en entrée, 1 en sortie, par global.anthropic.claude-haiku-5-5",
    },
    {
      plateforme: "google-cloud",
      env: (url: string) => ({ ANTHROPIC_GOOGLE_CLOUD_BASE_URL: url, ANTHROPIC_GOOGLE_CLOUD_PROJECT: "kalyo", ANTHROPIC_GOOGLE_CLOUD_WORKSPACE_ID: "wrkspc_gc", GOOGLE_APPLICATION_CREDENTIALS: "/inutilise.json" }),
      chemin: "/v1/messages/count_tokens",
      entetes: { authorization: "Bearer jeton-google-factice" },
      modele: "claude-haiku-5-5",
      resultat: "5 jetons comptés par claude-haiku-5-5",
    },
    {
      // Google géré par Google : un point d’accès :rawPredict
      plateforme: "vertex",
      env: (url: string) => ({ ANTHROPIC_VERTEX_BASE_URL: url, ANTHROPIC_VERTEX_PROJECT_ID: "kalyo", CLOUD_ML_REGION: "global", GOOGLE_APPLICATION_CREDENTIALS: "/inutilise.json" }),
      chemin: "/projects/kalyo/locations/global/publishers/anthropic/models/count-tokens:rawPredict",
      entetes: { authorization: "Bearer jeton-google-factice" },
      modele: "claude-haiku-5-5",
      resultat: "5 jetons comptés par claude-haiku-5-5",
    },
    {
      plateforme: "foundry",
      env: (url: string) => ({ ANTHROPIC_FOUNDRY_BASE_URL: url, ANTHROPIC_FOUNDRY_API_KEY: "cle-foundry-factice" }),
      chemin: "/v1/messages/count_tokens",
      entetes: { "x-api-key": "cle-foundry-factice" },
      modele: "claude-haiku-5-5",
      resultat: "5 jetons comptés par claude-haiku-5-5",
    },
  ] as const;

  for (const { plateforme, env, chemin, entetes, modele, resultat } of cas) {
    it(`${plateforme} : ${chemin}`, async () => {
      const faux = await demarrerFauxCloud();
      try {
        assert.deepEqual(identifiantsManquants(plateforme, env(faux.url)), []);
        assert.equal(await premiereRequete(plateforme, env(faux.url), { authGoogle: authGoogle() }), resultat);
        assert.equal(faux.requetes.length, 1);
        const [requete] = faux.requetes;
        assert.equal(requete?.chemin, chemin);
        for (const [nom, valeur] of Object.entries(entetes)) assert.equal(requete?.entetes[nom], valeur, nom);
        assert.equal(requete?.corps.model, modele);
        if (plateforme === "bedrock-runtime" || plateforme === "vertex") assert.equal(requete?.corps.anthropic_version, "2026-10-21");
      } finally {
        await faux.fermer();
      }
    });
  }
});

describe("creerClient et IRIS_PLATEFORME", () => {
  it("aws et google-cloud : le client complet de la plateforme", async () => {
    const faux = await demarrerFauxCloud();
    try {
      const aws = creerClient({ maxRetries: 0 }, { IRIS_PLATEFORME: "aws", ANTHROPIC_AWS_BASE_URL: faux.url, AWS_REGION: "eu-west-3", ANTHROPIC_AWS_WORKSPACE_ID: "wrkspc_aws", ANTHROPIC_AWS_API_KEY: "cle-aws-factice" });
      assert.ok(aws instanceof AnthropicAws);
      await aws.messages.countTokens({ model: modeleSur("aws", "claude-haiku-5-5"), messages: [{ role: "user", content: "Bonjour" }] });
      assert.equal(faux.requetes[0]?.entetes["anthropic-workspace-id"], "wrkspc_aws");
      // google-cloud : le même chemin, avec le client Google factice (sans lui, le
      // client chercherait les identifiants Google de la machine)
      assert.ok(clientComplet("google-cloud", {}, { ANTHROPIC_GOOGLE_CLOUD_BASE_URL: faux.url }, { authGoogle: authGoogle() }) instanceof AnthropicGoogleCloud);
    } finally {
      await faux.fermer();
    }
  });

  it("les clients réduits sont refusés, une plateforme inconnue aussi", () => {
    for (const plateforme of ["bedrock", "bedrock-runtime", "vertex", "foundry"]) {
      assert.throws(() => creerClient({}, { IRIS_PLATEFORME: plateforme }), new RegExp(`IRIS_PLATEFORME=${plateforme} : .*npm run plateformes -- ${plateforme}`));
    }
    assert.throws(() => creerClient({}, { IRIS_PLATEFORME: "azure" }), /plateforme inconnue/);
  });

  it("un identifiant donné par le code passe avant la plateforme", () => {
    const client = creerClient({ apiKey: "cle-factice", baseURL: "http://127.0.0.1:1" }, { IRIS_PLATEFORME: "bedrock" });
    assert.equal(client.constructor.name, "Anthropic");
  });
});

describe("ce qu’Iris garde et perd", () => {
  it("les ID des modèles", () => {
    assert.equal(modeleSur("anthropic", "claude-opus-5-5"), "claude-opus-5-5");
    assert.equal(modeleSur("bedrock", "claude-opus-5-5"), "anthropic.claude-opus-5-5");
    assert.equal(modeleSur("bedrock-runtime", "claude-opus-5-5"), "global.anthropic.claude-opus-5-5");
    assert.equal(modeleSur("vertex", "claude-haiku-4-5-20251001"), "claude-haiku-4-5@20251001");
    assert.equal(modeleSur("vertex", "claude-opus-5-5"), "claude-opus-5-5");
    assert.equal(modeleSur("foundry", "claude-opus-5-5"), "claude-opus-5-5");
  });

  it("le tableau : tout sur l’API d’Anthropic, l’en-tête MCP signalé sur AWS et Foundry", () => {
    const { entetes, lignes } = tableauDesPertes();
    assert.deepEqual(entetes, ["Iris utilise", "API", "AWS", "Bedrock", "Bedrock rt", "GC Anthropic", "GC Google", "Foundry"]);
    assert.equal(lignes.length, Object.keys(USAGES_D_IRIS).length);
    assert.ok(lignes.every((ligne) => ligne[1] === "oui"));
    // Iris envoie le nouvel en-tête ; AWS et Foundry ne listent que l’ancien
    assert.equal(BETA_MCP, "mcp-client-2026-09-15");
    assert.deepEqual(lignes.find(([nom]) => nom?.startsWith("Connecteur MCP"))?.slice(1), ["oui", "en partie", "non", "non", "oui", "non", "en partie"]);
    for (const plateforme of ["aws", "foundry"] as const) assert.match(PLATEFORMES[plateforme].usages.mcp.note ?? "", /mcp-client-2025-11-20 seulement/);
    // Les agents gérés : ni sur Google géré par Google, ni sur Foundry
    assert.deepEqual(bilan("vertex").non.filter((usage) => usage === "agents" || usage === "files"), ["files", "agents"]);
    assert.ok(bilan("foundry").non.includes("agents"));
    assert.deepEqual(bilan("anthropic").non, []);
    // Le client n’est accepté par creerClient que s’il est complet
    assert.deepEqual(
      PLATEFORMES_CONNUES.filter((plateforme) => PLATEFORMES[plateforme].clientComplet),
      ["anthropic", "aws", "google-cloud"],
    );
  });

  it("les identifiants : une variable de chaque groupe, et rien d’autre", () => {
    assert.deepEqual(identifiantsManquants("bedrock", {}), ["AWS_REGION ou AWS_DEFAULT_REGION ou ANTHROPIC_BEDROCK_MANTLE_BASE_URL", "AWS_BEARER_TOKEN_BEDROCK ou AWS_ACCESS_KEY_ID ou AWS_PROFILE"]);
    assert.deepEqual(identifiantsManquants("foundry", { ANTHROPIC_FOUNDRY_RESOURCE: "kalyo", ANTHROPIC_FOUNDRY_API_KEY: " " }), ["ANTHROPIC_FOUNDRY_API_KEY"]);
  });
});

describe("npm run plateformes", () => {
  const lancer = (args: string[], env: Record<string, string> = {}) =>
    promisify(execFile)("node_modules/.bin/tsx", ["src/afficher-plateformes.ts", ...args], {
      env: { PATH: process.env.PATH, HOME: mkdtempSync(join(tmpdir(), "iris-plateformes-")), ANTHROPIC_CONFIG_DIR: mkdtempSync(join(tmpdir(), "iris-plateformes-config-")), ...env },
    }).catch((erreur) => erreur);

  it("le tableau, puis le détail sans identifiants : aucune requête", async () => {
    const tout = await lancer([]);
    assert.match(tout.stdout, /^Connecteur MCP \(mcp-client-2026-09-15\)\s+oui\s+en partie\s+non\s+non\s+oui\s+non\s+en partie$/m);
    assert.match(tout.stdout, /^Microsoft Foundry : garde 6 usages sur 20, 6 en partie, en perd 8$/m);
    const foundry = await lancer(["foundry"]);
    assert.match(foundry.stdout, /^ {2}IRIS_PLATEFORME {4}refusé/m);
    assert.match(foundry.stdout, /^Aucune requête : il manque ANTHROPIC_FOUNDRY_RESOURCE ou ANTHROPIC_FOUNDRY_BASE_URL, puis ANTHROPIC_FOUNDRY_API_KEY\.$/m);
    const inconnue = await lancer(["azure"]);
    assert.equal(inconnue.code, 1);
  });

  it("avec les identifiants de la plateforme : la première requête", async () => {
    const faux = await demarrerFauxCloud();
    try {
      const aws = await lancer(["aws"], { ANTHROPIC_AWS_BASE_URL: faux.url, AWS_REGION: "eu-west-3", ANTHROPIC_AWS_WORKSPACE_ID: "wrkspc_aws", ANTHROPIC_AWS_API_KEY: "cle-aws-factice" });
      assert.match(aws.stdout, /^Première requête acceptée : 5 jetons comptés par claude-haiku-5-5\.$/m);
      assert.equal(faux.requetes.length, 1);
    } finally {
      await faux.fermer();
    }
  });
});
