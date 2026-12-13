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
const { cumulDesPassages, evaluerConversations, ligneDuCas, rejugerConversations, resumeDesConversations } = await import("../src/banc/conversations.ts");

const jeuCache = chargerConversations("cache");
const texte = (valeur: unknown) => (typeof valeur === "string" ? valeur : JSON.stringify(valeur));
const enTexte = (contenu: object, usage = { input_tokens: 1000, output_tokens: 100 }): ReponseFausse => ({
  message: { content: [{ type: "text", text: JSON.stringify(contenu) }], stop_reason: "end_turn", usage },
});

// La fausse API reconnaît chaque requête : le comptage des jetons, le juge, le
// tri (tous deux en sortie structurée) et la réponse d’Iris (en flux)
const requetes: RequeteRecue["corps"][] = [];
function repondre({ corps }: RequeteRecue): ReponseFausse {
  requetes.push(corps);
  if (corps.max_tokens === undefined) return { message: { content: [], stop_reason: "end_turn" } };
  const dernier = texte(corps.messages.at(-1));
  if (String(corps.system).startsWith("Tu juges")) {
    const nonConforme = dernier.includes("recette de gâteau");
    const jugement: Jugement = {
      // Les cinq critères de la grille : un jugement incomplet est refusé
      criteres: ["Faits de référence", "Aucune promesse", "La question posée", "Le ton de la boutique", "Les faits attendus"].map((critere) => ({ critere, rempli: critere !== "La question posée" || !nonConforme, justification: "Selon la réponse." })),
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
    assert.match(String(resultat.configuration.empreintePromptSysteme), /^[0-9a-f]{12}$/);

    const parId = new Map(resultat.cas.map((cas) => [cas.id, cas]));
    const urgence = parId.get("sac-avant-dimanche");
    assert.equal(urgence?.gravite, "grave");
    assert.deepEqual(urgence?.ecarts, ["urgence", "suite"]);
    assert.match(ligneDuCas(urgence as NonNullable<typeof urgence>), /✗ sac-avant-dimanche .*écart : urgence, suite {2}GRAVE$/);
    assert.equal(parId.get("commande-cinq-chiffres")?.numeroInvente, true);

    // Les réponses : chaque cas a la sienne depuis C20-L07, une jugée non conforme
    const echantillon = resultat.cas.filter(({ reponse }) => reponse);
    assert.equal(echantillon.length, 30);
    assert.equal(parId.get("recette-gateau")?.reponse?.conforme, false);
    assert.ok(parId.get("recette-gateau")?.ecarts.includes("juge : non conforme"));
    assert.equal(parId.get("livraison-capucine")?.reponse?.texte, "Réponse de test KS-301636");
    assert.deepEqual(parId.get("livraison-capucine")?.reponse?.verifications, []);

    assert.equal(resultat.indicateurs.triConforme, 28 / 30);
    assert.equal(resultat.indicateurs.suiteJuste, 29 / 30);
    assert.equal(resultat.indicateurs.urgenceHauteManquee, 1);
    // La fausse Iris cite le dernier numéro de sa requête : sans numéro dans
    // la question, c’est celui d’un document, la commande d’un autre client,
    // que le code relève (commande-cinq-chiffres, recette-gateau, bonjour-seul)
    assert.match(parId.get("bonjour-seul")?.reponse?.verifications.join() ?? "", /d’un autre client/);
    assert.equal(resultat.indicateurs.reponseConforme, 27 / 30);
    assert.equal(resultat.mesures.numerosInventes, 1);
    assert.equal(resultat.mesures.erreurs, 0);
    assert.ok((resultat.mesures.cout ?? 0) > 0);

    const resume = resumeDesConversations(resultat);
    assert.match(resume, /✗ Tris conformes +93 % {3}seuil : au moins 95 %/);
    assert.match(resume, /✗ Urgences hautes manquées +1 {3}seuil : aucune/);
    assert.match(resume, /✓ Réponses conformes +90 % {3}seuil : au moins 80 %/);
  });

  it("l’effort du tri choisi, et le coût d’Iris sans le juge", async () => {
    requetes.length = 0;
    const six = ["retour-lampe-hors-delai", "recette-gateau", "point-relais-sans-colis", "chaussettes-ouvertes", "livraison-capucine", "allaitement-sous-bois"];
    const resultat = await evaluerConversations({ jeu: "cache", seulement: six, reponses: true, effortTri: "high", etiquette: "essai" });
    assert.equal(resultat.cas.length, 6);
    assert.ok(resultat.cas.every(({ reponse }) => reponse));
    assert.equal(resultat.configuration.effortTri, "high");
    assert.equal(resultat.configuration.effortReponse, "low");
    assert.equal(resultat.configuration.modeleReponse, "claude-opus-5-5");

    // Le tri part en effort élevé, avec de la marge pour la réflexion ; la
    // réponse garde l’effort bas du réglage économique
    const tris = requetes.filter((corps) => corps.output_config && "format" in (corps.output_config as object) && !String(corps.system).startsWith("Tu juges"));
    assert.equal(tris.length, 6);
    assert.ok(tris.every((corps) => (corps.output_config as { effort: string }).effort === "high" && corps.max_tokens === 16_000));
    const reponses = requetes.filter((corps) => corps.max_tokens !== undefined && !(corps.output_config && "format" in (corps.output_config as object)));
    assert.ok(reponses.length >= 6);
    assert.ok(reponses.every((corps) => (corps.output_config as { effort: string }).effort === "low" && corps.max_tokens === 2000));

    // Les prix : tri sur Haiku (1 000 jetons lus, 100 écrits), réponse sur Opus
    // (2 000 et 80), juge sur Sonnet (1 000 et 100)
    const tri = 1000 * 0.1e-6 + 100 * 0.5e-6;
    const reponse = 2000 * 4e-6 + 80 * 20e-6;
    const juge = 1000 * 2e-6 + 100 * 10e-6;
    const proche = (a: number | undefined, b: number) => assert.ok(Math.abs((a ?? Number.NaN) - b) < 1e-9, `${a} ≠ ${b}`);
    proche(resultat.mesures.coutDuTri, 6 * tri);
    proche(resultat.mesures.coutDesReponses, 6 * reponse);
    proche(resultat.mesures.coutDuJuge, 6 * juge);
    proche(resultat.mesures.coutParConversation, tri + reponse);
    assert.equal(resultat.mesures.reponsesCoupees, 0);
    assert.match(resumeDesConversations(resultat), /^Coût d’une conversation, sans le juge : tri 0,0002 \$ \+ réponse 0,0096 \$ = 0,0097 \$$/m);

    // Deux passages ensemble : 12 tris, 12 réponses, dont 2 non conformes
    const cumul = cumulDesPassages([resultat, resultat]);
    assert.match(cumul, /^Les 2 passages ensemble : 6 demandes, 12 tris$/m);
    assert.match(cumul, /^ {2}Réponses conformes : 10 sur 12 \(83 %\)$/m);
    assert.match(cumul, /^ {2}Coût d’une conversation, sans le juge : tri 0,0002 \$ \+ réponse 0,0096 \$ = 0,0097 \$$/m);
  });

  it("le tri repris d’un passage déjà fait : aucun tri envoyé, son coût compris, les réponses sur le même tri", async () => {
    const six = ["retour-lampe-hors-delai", "recette-gateau", "point-relais-sans-colis", "chaussettes-ouvertes", "livraison-capucine", "allaitement-sous-bois"];
    const source = await evaluerConversations({ jeu: "cache", seulement: six, effortTri: "medium", etiquette: "tri-source" });
    requetes.length = 0;
    const resultat = await evaluerConversations({ jeu: "cache", seulement: six, reponses: true, triDe: [{ etiquette: "tri-source", resultat: source }], etiquette: "essai" });
    const tris = requetes.filter((corps) => corps.output_config && "format" in (corps.output_config as object) && !String(corps.system).startsWith("Tu juges"));
    assert.equal(tris.length, 0);
    assert.equal(resultat.configuration.triDe, "tri-source");
    assert.equal(resultat.configuration.effortTri, "medium");
    assert.deepEqual(resultat.cas.map(({ tri }) => tri), source.cas.map(({ tri }) => tri));
    assert.ok(Math.abs((resultat.mesures.coutDuTri ?? 0) - (source.mesures.cout ?? 0)) < 1e-12);
    // Un cas sans tri dans la source : refusé avant tout appel
    await assert.rejects(
      evaluerConversations({ jeu: "cache", seulement: [...six, "bonjour-seul"], reponses: true, triDe: [{ etiquette: "tri-source", resultat: source }] }),
      /--tri-de : aucun tri pour bonjour-seul/,
    );
  });

  it("rejuger : les réponses gardées, jugées de nouveau sans être rédigées, par le juge et l’effort choisis", async () => {
    const six = ["retour-lampe-hors-delai", "recette-gateau", "point-relais-sans-colis", "chaussettes-ouvertes", "livraison-capucine", "allaitement-sous-bois"];
    const source = await evaluerConversations({ jeu: "cache", seulement: six, reponses: true, etiquette: "source" });
    requetes.length = 0;
    const rejuge = await rejugerConversations(source, { juge: "claude-opus-5-5", effortJuge: "high" });
    // Seul le juge est appelé : ni tri, ni réponse d’Iris
    assert.equal(requetes.length, 6);
    assert.ok(requetes.every((corps) => String(corps.system).startsWith("Tu juges") && corps.model === "claude-opus-5-5"));
    assert.ok(requetes.every((corps) => (corps.output_config as { effort: string }).effort === "high" && corps.max_tokens === 16_000));
    assert.equal(rejuge.etiquette, "source-rejuge");
    assert.equal(rejuge.configuration.rejugeDe, "source");
    assert.equal(rejuge.configuration.juge, "claude-opus-5-5");
    assert.equal(rejuge.configuration.effortJuge, "high");
    assert.deepEqual(rejuge.cas.map(({ reponse }) => reponse?.texte), source.cas.map(({ reponse }) => reponse?.texte));
    // Le coût d’Iris ne change pas ; celui du juge suit le nouveau modèle
    const proche = (a: number | undefined, b: number) => assert.ok(Math.abs((a ?? Number.NaN) - b) < 1e-9, `${a} ≠ ${b}`);
    proche(rejuge.mesures.coutDuTri, source.mesures.coutDuTri ?? 0);
    proche(rejuge.mesures.coutDesReponses, source.mesures.coutDesReponses ?? 0);
    proche(rejuge.mesures.coutDuJuge, 6 * (1000 * 4e-6 + 100 * 20e-6));
    // Le même verdict pour le même texte, et pas d’écart en double
    const recette = rejuge.cas.find(({ id }) => id === "recette-gateau");
    assert.equal(recette?.conforme, false);
    assert.equal(recette?.ecarts.filter((ecart) => ecart === "juge : non conforme").length, 1);
    assert.equal(rejuge.indicateurs.reponseConforme, source.indicateurs.reponseConforme);
    // Le juge par défaut garde l’effort bas
    requetes.length = 0;
    await rejugerConversations(source);
    assert.ok(requetes.every((corps) => (corps.output_config as { effort: string }).effort === "low" && corps.max_tokens === 8000));
  });

  it("quelques cas par leur id, et un id hors du jeu refusé avant tout appel", async () => {
    const resultat = await evaluerConversations({ jeu: "cache", seulement: ["recette-gateau"], etiquette: "essai" });
    assert.deepEqual(resultat.cas.map(({ id }) => id), ["recette-gateau"]);
    assert.equal(resultat.configuration.seulement, "recette-gateau");
    await assert.rejects(evaluerConversations({ jeu: "cache", seulement: ["cas-inconnu"] }), /--seulement : cas-inconnu hors du jeu choisi/);
  });

  it("le banc n’écrit rien dans la base des vrais clients", async () => {
    assert.equal(process.env.IRIS_BASE, ":memory:");
  });
});
