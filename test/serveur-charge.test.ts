import "./environnement.ts";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { AddressInfo } from "node:net";
import { demarrerFausseApi, type ReponseFausse, type RequeteRecue } from "../src/fausse-api.ts";

// Le chat sous la charge, de bout en bout : le vrai serveur, la vraie file
// d’attente, le vrai widget côté serveur (les événements SSE), contre la
// fausse API. Aucune vraie clé, aucun appel à l’API.
// Une fausse API à elle : les fichiers de test tournent en parallèle
const PORT_FAUSSE_API = 3294;
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${PORT_FAUSSE_API}`;
process.env.IRIS_BASE = ":memory:";
process.env.IRIS_PSEUDONYMES_SECRET = "secret-de-test";
process.env.IRIS_PROFILS = "/dev/null/aucun-profil.json";

const TRI = { intention: "question_produit", numeroCommande: null, urgence: "basse", clarification: null, resume: "Question sur une lampe" };

// Le mode de la fausse API : tout passe, ou les réponses d’Iris reçoivent 429
let mode: "normal" | "limite" = "normal";
const secoursDemandes: RequeteRecue[] = [];
const scenario = (requete: RequeteRecue): ReponseFausse => {
  const { corps } = requete;
  const systeme = JSON.stringify(corps.system ?? "");
  // La réponse de secours : Claude Haiku 5.5, deux phrases, sans outil
  if (systeme.includes("Le service est très demandé")) {
    secoursDemandes.push(requete);
    return { message: { content: [{ type: "text", text: "Votre message est bien reçu. Un conseiller vous répond ici dès que possible." }], stop_reason: "end_turn" } };
  }
  // Le tri
  if (corps.model === "claude-haiku-5-5") return { message: { content: [{ type: "text", text: JSON.stringify(TRI) }], stop_reason: "end_turn" } };
  // La réponse d’Iris
  if (mode === "limite") {
    return {
      erreur: { statut: 429, type: "rate_limit_error", message: "Ramp limit exceeded", details: { error_code: "ramp_limit_exceeded" } },
      entetes: { "retry-after": "0.05" },
    };
  }
  return { message: { content: [{ type: "text", text: "Cette lampe existe en deux tailles." }], stop_reason: "end_turn" }, delai: 300 };
};

let api: Awaited<ReturnType<typeof demarrerFausseApi>>;
let adresse: string;
let fermer: () => Promise<unknown>;
before(async () => {
  api = await demarrerFausseApi(scenario, { port: PORT_FAUSSE_API, journal: () => {} });
  const { app } = await import("../src/serveur.ts");
  await app.listen({ port: 0, host: "127.0.0.1" });
  adresse = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  fermer = () => app.close();
});
after(async () => {
  await fermer();
  await api.fermer();
});

// Un message envoyé comme le widget, et ses événements SSE dans l’ordre
async function envoyer(client: string, message = "La lampe Dune existe-t-elle en grand ?") {
  const reponse = await fetch(`${adresse}/api/boutiques/atelier-lumen/conversations/${client}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
  const texte = await reponse.text();
  return texte
    .split("\n\n")
    .filter(Boolean)
    .map((bloc) => ({ evenement: /^event: (.*)$/m.exec(bloc)?.[1], donnees: JSON.parse(/^data: (.*)$/m.exec(bloc)?.[1] ?? "{}") }));
}

describe("le chat sous la charge", () => {
  it("au-delà de quatre réponses en cours, le client apprend sa place, puis reçoit sa réponse", async () => {
    const toutes = await Promise.all(Array.from({ length: 6 }, (_, rang) => envoyer(`pic-${rang}`)));
    const attendues = toutes.filter((evenements) => evenements.some(({ evenement }) => evenement === "attente"));
    assert.equal(attendues.length, 2);
    for (const evenements of toutes) {
      assert.ok(evenements.some(({ evenement }) => evenement === "texte"), JSON.stringify(evenements));
      assert.ok(!evenements.some(({ evenement }) => evenement === "secours"));
    }
    // L’attente vient avant le premier mot
    const premiere = attendues[0] ?? [];
    assert.ok(premiere.findIndex(({ evenement }) => evenement === "attente") < premiere.findIndex(({ evenement }) => evenement === "texte"));
  });

  it("des 429 jusqu’au bout : la réponse de secours, avec le profil de la boutique, et la demande transmise au conseiller", async () => {
    mode = "limite";
    const evenements = await envoyer("limite-1");
    const secours = evenements.find(({ evenement }) => evenement === "secours");
    assert.equal(secours?.donnees.message, "Votre message est bien reçu. Un conseiller vous répond ici dès que possible.");
    assert.equal(secoursDemandes.length, 1);
    assert.equal(secoursDemandes[0]?.corps.max_tokens, 300);
    assert.equal(secoursDemandes[0]?.corps.tools, undefined);
    const { lireTransmissions } = await import("../src/conversations.ts");
    assert.ok(lireTransmissions("atelier-lumen").some(({ client }) => client === "limite-1"));
    // La file a vu les 429 : elle a réduit le nombre de réponses en cours
    const { fileDesReponses } = await import("../src/file-attente.ts");
    assert.ok(fileDesReponses.limite < 4);
  });
});
