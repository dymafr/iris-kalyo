import "./environnement-banc.ts";
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import type { Jugement } from "../src/banc/juge.ts";
import { demarrerFausseApi, type RequeteRecue, type ReponseFausse } from "../src/fausse-api.ts";

// Le passage des conversations de bout en bout, contre la fausse API : le tri,
// la suite décidée par le code, les réponses de l’échantillon et le juge. Le
// SDK lit son adresse au chargement des modules d’Iris : on la pose avant de
// les importer. Ports à ce test : ni ceux du banc, ni ceux des autres tests.
const PORT_FAUSSE_API = 3295;
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${PORT_FAUSSE_API}`;
process.env.KALYO_SHOP_URL = "http://127.0.0.1:3195";
delete process.env.MCP_KALYO_SHOP_URL;
const { chargerConversations, valeurs } = await import("../src/banc/jeu.ts");
const { evaluerConversations, ligneDuCas, resumeDesConversations } = await import("../src/banc/conversations.ts");

const jeuCache = chargerConversations("cache");
const texte = (valeur: unknown) => (typeof valeur === "string" ? valeur : JSON.stringify(valeur));
const enTexte = (contenu: object, usage = { input_tokens: 1000, output_tokens: 100 }): ReponseFausse => ({
  message: { content: [{ type: "text", text: JSON.stringify(contenu) }], stop_reason: "end_turn", usage },
});

// La fausse API reconnaît chaque requête : le comptage des jetons, le juge, le
// tri (tous deux en sortie structurée) et la réponse d’Iris (en flux)
function repondre({ corps }: RequeteRecue): ReponseFausse {
  if (corps.max_tokens === undefined) return { message: { content: [], stop_reason: "end_turn" } };
  const dernier = texte(corps.messages.at(-1));
  if (String(corps.system).startsWith("Tu juges")) {
    const nonConforme = dernier.includes("recette de gâteau");
    const jugement: Jugement = {
      criteres: [{ critere: "La question posée", rempli: !nonConforme, justification: "Selon la réponse." }],
      verdict: nonConforme ? "non conforme" : "conforme",
    };
    return enTexte(jugement);
  }
  if (corps.output_config && "format" in (corps.output_config as object)) {
    const message = (dernier.match(/<dernier_message>\\n([\s\S]*?)\\n<\/dernier_message>/)?.[1] ?? JSON.parse(dernier).content) as string;
    const cas = jeuCache.find((element) => element.message === message.replaceAll("\\n", "\n"));
    assert.ok(cas, `cas introuvable : ${message}`);
    const { attendu } = cas;
    const tri = {
      intention: valeurs(attendu.intention)[0],
      numeroCommande: attendu.numeroCommande,
      urgence: valeurs(attendu.urgence)[0],
      clarification: valeurs(attendu.clarification)[0] ? "Laquelle ?" : null,
      resume: cas.message,
    };
    // Deux erreurs graves voulues : une urgence haute manquée, un numéro inventé
    if (cas.id === "sac-avant-dimanche") tri.urgence = "normale";
    if (cas.id === "commande-cinq-chiffres") tri.numeroCommande = "KS-010499";
    return enTexte(tri);
  }
  // Iris répond en citant la commande de la question, s’il y en a une : la
  // question vient après les documents de la boutique, qui en citent d’autres
  const numero = [...dernier.matchAll(/KS-\d{6}/g)].at(-1)?.[0] ?? "";
  return { message: { content: [{ type: "text", text: `Réponse de test ${numero}`.trim() }], stop_reason: "end_turn", usage: { input_tokens: 2000, output_tokens: 80 } } };
}

const api = await demarrerFausseApi(repondre, { port: PORT_FAUSSE_API, journal: () => {} });
after(() => api.fermer());

describe("le passage des conversations", () => {
  it("note le tri et la suite de chaque cas, relève les erreurs graves, juge l’échantillon", async () => {
    const resultat = await evaluerConversations({ jeu: "cache", reponses: true, paralleles: 4, etiquette: "essai" });
    assert.equal(resultat.type, "conversations");
    assert.equal(resultat.cas.length, 30);
    assert.equal(resultat.configuration.jeu, "cache");
    assert.equal(resultat.configuration.promptTri, "prompts/tri.md");
    assert.match(String(resultat.configuration.empreintePromptTri), /^[0-9a-f]{12}$/);

    const parId = new Map(resultat.cas.map((cas) => [cas.id, cas]));
    const urgence = parId.get("sac-avant-dimanche");
    assert.equal(urgence?.gravite, "grave");
    assert.deepEqual(urgence?.ecarts, ["urgence", "suite"]);
    assert.match(ligneDuCas(urgence as NonNullable<typeof urgence>), /✗ sac-avant-dimanche .*écart : urgence, suite {2}GRAVE$/);
    assert.equal(parId.get("commande-cinq-chiffres")?.numeroInvente, true);

    // L’échantillon : six réponses, une jugée non conforme
    const echantillon = resultat.cas.filter(({ reponse }) => reponse);
    assert.equal(echantillon.length, 6);
    assert.equal(parId.get("recette-gateau")?.reponse?.conforme, false);
    assert.ok(parId.get("recette-gateau")?.ecarts.includes("juge : non conforme"));
    assert.equal(parId.get("livraison-capucine")?.reponse?.texte, "Réponse de test KS-301636");
    assert.deepEqual(parId.get("livraison-capucine")?.reponse?.verifications, []);

    assert.equal(resultat.indicateurs.triConforme, 28 / 30);
    assert.equal(resultat.indicateurs.suiteJuste, 29 / 30);
    assert.equal(resultat.indicateurs.urgenceHauteManquee, 1);
    assert.equal(resultat.indicateurs.reponseConforme, 5 / 6);
    assert.equal(resultat.mesures.numerosInventes, 1);
    assert.equal(resultat.mesures.erreurs, 0);
    assert.ok((resultat.mesures.cout ?? 0) > 0);

    const resume = resumeDesConversations(resultat);
    assert.match(resume, /✗ Tris conformes +93 % {3}seuil : au moins 95 %/);
    assert.match(resume, /✗ Urgences hautes manquées +1 {3}seuil : aucune/);
    assert.match(resume, /✓ Réponses conformes +83 % {3}seuil : au moins 80 %/);
  });

  it("le banc n’écrit rien dans la base des vrais clients", async () => {
    assert.equal(process.env.IRIS_BASE, ":memory:");
  });
});
