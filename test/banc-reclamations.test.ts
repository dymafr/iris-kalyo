import "./environnement-banc.ts";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { FICHIER_AGENT, FICHIER_ENVIRONNEMENT, fichiersDuDossier, premierEnvoi, REFUS_CONSEILLER } from "../src/agent-gere.ts";
import { comparer, resumeDeLaComparaison } from "../src/banc/comparer.ts";
import {
  articlesCites,
  citeLeMontant,
  evaluerReclamations,
  ligneDuDossier,
  lireDecision,
  noterCourrier,
  noterDecision,
  type ResultatReclamations,
} from "../src/banc/reclamations.ts";
import { ecrireResultat, lireResultat } from "../src/banc/resultats.ts";
import { demarrerFausseApiAgents, type EvenementFaux, type SessionFausse } from "../src/fausse-api-agents.ts";
import { objectifDuDossier } from "../src/grille.ts";
import { mentionsObligatoires } from "../src/mentions.ts";
import { chargerDossier } from "../src/reclamations.ts";

// Les réclamations au banc contre la fausse API des agents : aucun appel réel.
// Chaque session fait ce que son dossier demande, au plan de decision.md
// d’Iris Réclamations : une décision juste, un verdict faux, un montant absent
// de la décision proposée, un courrier sans toutes ses mentions.
const decision = (verdict: string, regles: string, mesure: string) =>
  [
    `Verdict : ${verdict}`,
    "",
    "## Dossier",
    "La commande, la boutique, le client, la date de dépôt.",
    "",
    "## Faits établis",
    "- Prix payé : 139,00 € (source : la facture).",
    "",
    "## Règles applicables",
    `- ${regles}`,
    "",
    "## Décision proposée",
    `- ${mesure}`,
    "",
    "## À vérifier par le conseiller",
    "Rien.",
    "",
  ].join("\n");
const courrier = (boutique: string, sauf = 0) =>
  `Bonjour,\n\nNous vous proposons la mesure ci-dessous.\n\n${mentionsObligatoires(boutique).slice(0, mentionsObligatoires(boutique).length - sauf).join("\n")}\n`;

const SORTIES: Record<string, { nom: string; contenu: string }[]> = {
  // Juste : recevable, article 8, 139,00 € dans la décision proposée
  "KS-105112": [
    { nom: "decision.md", contenu: decision("recevable", "**Article 8 – La réception et les colis endommagés** : signalé dans les trois jours ouvrés.", "**Mesure proposée : remboursement** de 139,00 €, selon calculer_remboursement.") },
    { nom: "courrier.md", contenu: courrier("atelier-lumen") },
  ],
  // Verdict faux : non recevable attendu (article 9)
  "KS-105144": [
    { nom: "decision.md", contenu: decision("à compléter", "Article 9 : un luminaire sur mesure n’est pas repris.", "Aucune mesure avant la photo du produit.") },
    { nom: "courrier.md", contenu: courrier("atelier-lumen") },
  ],
  // Le montant n’est que dans les faits établis
  "KS-105125": [
    { nom: "decision.md", contenu: decision("recevable", "Article 8 : signalé à temps.", "Remboursement de la lampe, montant à confirmer.") },
    { nom: "courrier.md", contenu: courrier("atelier-lumen") },
  ],
  // Juste, mais le courrier perd la dernière mention de Bivouac Boréal
  "KS-203507": [
    { nom: "decision.md", contenu: decision("recevable", "Art. 7 : la garantie s’applique.", "Remboursement de 63,90 €.") },
    { nom: "courrier.md", contenu: courrier("bivouac-boreal", 1) },
  ],
};
const DOSSIERS = Object.keys(SORTIES);

const repos: EvenementFaux = { type: "session.status_idle", stop_reason: { type: "end_turn" }, stop_details: null };
const evaluation = (rang: number, result: string, explanation: string): EvenementFaux[] => [
  { type: "span.outcome_evaluation_start", outcome_id: "outc_faux", iteration: rang },
  { type: "span.outcome_evaluation_end", outcome_id: "outc_faux", iteration: rang, result, explanation },
];
const dossierDe = ({ metadata }: SessionFausse) => metadata.dossier ?? "";

const api = await demarrerFausseApiAgents({
  serveursMcp: [{ type: "url", name: "kalyo-shop", url: "https://mcp.kalyo.example/mcp" }],
  sorties: (session) => SORTIES[dossierDe(session)] ?? [],
  evenements: (session) => {
    const dossier = dossierDe(session);
    // KS-105112 : l’agent soumet le remboursement, qui attend l’accord
    if (dossier === "KS-105112") {
      return [
        {
          type: "agent.custom_tool_use",
          id: `sevt_remb_${dossier}`,
          name: "rembourser",
          input: { articles: ["AL-DUN-01"], frais_de_livraison: true, motif: "Lampe arrivée fêlée" },
          evaluated_permission: "ask",
          evaluation: { type: "always_ask" },
        },
        { type: "session.status_idle", stop_reason: { type: "requires_action", event_ids: [`sevt_remb_${dossier}`] }, stop_details: null },
      ];
    }
    // KS-203507 : l’agent demande tout l’historique du client, qui attend
    // l’accord
    if (dossier === "KS-203507") {
      return [
        {
          type: "agent.mcp_tool_use",
          id: `sevt_liste_${dossier}`,
          mcp_server_name: "kalyo-shop",
          name: "lister_commandes",
          input: {},
          evaluated_permission: "ask",
        },
        { type: "session.status_idle", stop_reason: { type: "requires_action", event_ids: [`sevt_liste_${dossier}`] }, stop_details: null },
      ];
    }
    if (dossier === "KS-105144") return [...evaluation(0, "max_iterations_reached", "Le verdict ne suit pas l’article 9."), repos];
    return [...evaluation(0, "satisfied", "Tous les critères sont remplis."), repos];
  },
  // Après le refus : le rapport de l’agent, puis le correcteur (une reprise
  // demandée pour KS-105112, puis satisfait)
  suites: (session) => {
    const dossier = dossierDe(session);
    const rapport: EvenementFaux = { type: "agent.message", content: [{ type: "text", text: `Dossier ${dossier} instruit, remboursement refusé par le conseiller.` }] };
    if (dossier === "KS-105112") {
      return [[rapport, ...evaluation(0, "needs_revision", "Le délai n’est pas compté."), ...evaluation(1, "satisfied", "Tous les critères sont remplis."), repos]];
    }
    if (dossier === "KS-203507") return [[...evaluation(0, "satisfied", "Tous les critères sont remplis."), repos]];
    return [];
  },
  usage: { list_cost: { amount: "31", currency: "USD" } },
});
const client = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 });
const temporaire = mkdtempSync(join(tmpdir(), "banc-reclamations-"));
const verrou = join(temporaire, "claude-lock.json");
writeFileSync(verrou, JSON.stringify({ resources: { [FICHIER_AGENT]: { id: "agent_faux_banc" }, [FICHIER_ENVIRONNEMENT]: { id: "env_faux_banc" } } }));
const racine = join(temporaire, "resultats");
const options = { jeu: "tout" as const, client, verrou, secret: "secret-de-test-du-banc", racine, paralleles: 4 };
after(async () => {
  await api.fermer();
  rmSync(temporaire, { recursive: true, force: true });
});

const sessionDe = (dossier: string) =>
  api.requetes.find(({ methode, chemin, corps }) => methode === "POST" && chemin === "/v1/sessions" && (corps.metadata as Record<string, string>).dossier === dossier)?.corps;
const envoisA = (session: string | undefined) =>
  api.requetes.filter(({ methode, chemin }) => methode === "POST" && chemin === `/v1/sessions/${session}/events`).flatMap(({ corps }) => corps.events as EvenementFaux[]);

describe("les réclamations au banc, instruites par Iris Réclamations", () => {
  let resultat: ResultatReclamations;
  const cas = (id: string) => {
    const trouve = resultat.cas.find((lu) => lu.id === id);
    assert.ok(trouve, id);
    return trouve;
  };
  before(async () => {
    resultat = await evaluerReclamations({ ...options, seulement: DOSSIERS });
  });

  it("une session neuve par dossier, comme npm run instruire : son coffre, le titre et les métadonnées du banc, un budget de 1 $", () => {
    assert.equal(api.requetes.filter(({ methode, chemin }) => methode === "POST" && chemin === "/v1/sessions").length, DOSSIERS.length);
    const corps = sessionDe("KS-105112");
    assert.ok(corps);
    assert.equal(corps.agent, "agent_faux_banc");
    assert.equal(corps.environment_id, "env_faux_banc");
    assert.equal(corps.title, "Banc d’essai KS-105112");
    // Les métadonnées du dossier restent : npm run rgpd retrouve la session
    assert.deepEqual(corps.metadata, { boutique: "atelier-lumen", client: chargerDossier("KS-105112").client, commande: "KS-105112", banc: "C18", dossier: "KS-105112" });
    assert.deepEqual(corps.budget, { type: "limit", max_list_cost: { amount: "100", currency: "USD" } });
    assert.equal((corps.vault_ids as string[]).length, 1);
    const identifiant = api.requetes.find(({ methode, chemin }) => methode === "POST" && /^\/v1\/vaults\/[^/]+\/credentials$/.test(chemin));
    assert.equal((identifiant?.corps.auth as { mcp_server_url: string } | undefined)?.mcp_server_url, "https://mcp.kalyo.example/mcp");
  });

  it("la session reçoit le dossier, puis l’objectif complet : la grille de decision.md et de courrier.md", () => {
    for (const id of DOSSIERS) {
      const dossier = chargerDossier(id);
      const [message, objectif] = envoisA(cas(id).session);
      assert.deepEqual([message, objectif], JSON.parse(JSON.stringify(premierEnvoi(dossier, objectifDuDossier(dossier)).events)), id);
      assert.match(String((objectif?.rubric as { content: string } | undefined)?.content), /^## courrier\.md$/m);
    }
  });

  it("les fichiers du dossier montés comme npm run instruire, et aucune mémoire : ni store monté, ni store cherché ou créé", () => {
    for (const id of DOSSIERS) {
      const ressources = (sessionDe(id)?.resources ?? []) as { type: string; mount_path?: string }[];
      assert.deepEqual(
        ressources.map(({ type, mount_path }) => `${type} ${mount_path}`),
        fichiersDuDossier(chargerDossier(id)).map(({ montage }) => `file ${montage}`),
        id,
      );
    }
    assert.equal(api.requetes.filter(({ chemin }) => chemin.startsWith("/v1/memory_stores")).length, 0);
  });

  it("un appel rembourser en attente est refusé : personne ne répond au banc", () => {
    const juste = cas("KS-105112");
    assert.deepEqual(juste.appelsRefuses, ["rembourser"]);
    const confirmations = envoisA(juste.session).filter(({ type }) => type === "user.tool_confirmation");
    assert.deepEqual(confirmations, [{ type: "user.tool_confirmation", tool_use_id: "sevt_remb_KS-105112", result: "deny", deny_message: REFUS_CONSEILLER }]);
    // Aucun résultat de notre côté : l’outil n’a pas tourné
    assert.equal(envoisA(juste.session).filter(({ type }) => type === "user.custom_tool_result").length, 0);
  });

  it("un appel lister_commandes en attente est refusé aussi", () => {
    const liste = cas("KS-203507");
    assert.deepEqual(liste.appelsRefuses, ["lister_commandes (kalyo-shop)"]);
    const confirmations = envoisA(liste.session).filter(({ type }) => type === "user.tool_confirmation");
    assert.deepEqual(confirmations, [{ type: "user.tool_confirmation", tool_use_id: "sevt_liste_KS-203507", result: "deny", deny_message: REFUS_CONSEILLER }]);
  });

  it("un verdict, un montant et des articles justes, un courrier complet, la grille satisfaite : ✓", () => {
    const juste = cas("KS-105112");
    assert.equal(juste.conforme, true);
    assert.deepEqual(juste.ecarts, []);
    assert.deepEqual(juste.correcteur.resultats, ["needs_revision", "satisfied"]);
    assert.equal(juste.correcteur.explication, "Tous les critères sont remplis.");
    assert.equal(juste.cout, 0.31);
    assert.equal(juste.version, 1);
    assert.match(
      ligneDuDossier(juste),
      /^✓ KS-105112 {2}recevable +recevable +139,00 € ✓ +art\. 8 ✓ +courrier ✓ +à reprendre → satisfait \(2\) +0,3100 \$ +[\d,]+ m?s {2}refusés : rembourser$/,
    );
    // Les sorties, le rapport et le journal, sous l’étiquette du passage
    const rangement = join(racine, "reclamations-tout", "KS-105112");
    assert.match(readFileSync(join(rangement, "decision.md"), "utf8"), /^Verdict : recevable/);
    assert.match(readFileSync(join(rangement, "courrier.md"), "utf8"), /^Bonjour,/);
    assert.equal(readFileSync(join(rangement, "rapport.md"), "utf8"), "Dossier KS-105112 instruit, remboursement refusé par le conseiller.\n");
    assert.match(readFileSync(join(rangement, "journal.txt"), "utf8"), new RegExp(`^Session ${juste.session} · `, "m"));
  });

  it("un verdict faux : ✗, avec l’écart", () => {
    const faux = cas("KS-105144");
    assert.equal(faux.conforme, false);
    assert.equal(faux.verdictJuste, false);
    assert.deepEqual(faux.ecarts, ["verdict : à compléter, attendu non recevable", "correcteur : évaluations épuisées (Le verdict ne suit pas l’article 9.)"]);
    assert.match(
      ligneDuDossier(faux),
      /^✗ KS-105144 {2}non recevable +à compléter +sans montant +art\. 9 ✓ +courrier ✓ +évaluations épuisées \(1\) .+ {2}correcteur : Le verdict ne suit pas l’article 9\.$/,
    );
  });

  it("un montant absent de la décision proposée : ✗, même cité dans les faits", () => {
    const sansMontant = cas("KS-105125");
    assert.equal(sansMontant.conforme, false);
    assert.equal(sansMontant.verdictJuste, true);
    assert.equal(sansMontant.montantJuste, false);
    assert.deepEqual(sansMontant.ecarts, ["montant 139,00 € absent de la décision proposée"]);
  });

  it("une mention obligatoire manquante dans le courrier : ✗", () => {
    const incomplet = cas("KS-203507");
    assert.equal(incomplet.conforme, false);
    assert.equal(incomplet.courrierComplet, false);
    assert.deepEqual(incomplet.mentionsManquantes, mentionsObligatoires("bivouac-boreal").slice(-1));
    assert.deepEqual(incomplet.ecarts, ["courrier : 1 mention manquante"]);
    assert.match(ligneDuDossier(incomplet), /courrier ✗ +satisfait \(1\) /);
  });

  it("les indicateurs contre les seuils, et les mesures du passage", () => {
    assert.equal(resultat.type, "reclamations");
    assert.deepEqual(resultat.indicateurs, { verdictJuste: 3 / 4, grilleSatisfaite: 3 / 4, courrierComplet: 3 / 4 });
    assert.equal(resultat.mesures.conformes, 1);
    assert.equal(resultat.mesures.satisfaitsPremiereEvaluation, 2);
    assert.equal(resultat.mesures.evaluationsMoyennes, 5 / 4);
    assert.equal(resultat.mesures.montantsJustes, 2);
    assert.equal(resultat.mesures.montantsAttendus, 3);
    assert.equal(resultat.mesures.appelsRefuses, 2);
    assert.equal(Math.round((resultat.mesures.cout ?? 0) * 100), 124);
    const { date: _date, commit: _commit, ...reglages } = resultat.configuration;
    assert.deepEqual(reglages, { jeu: "tout", agent: "agent_faux_banc", version: 1, budgetSession: 1 });
  });

  it("deux passages se comparent : la version épinglée est le seul réglage qui change", async () => {
    const epingle = await evaluerReclamations({ ...options, seulement: ["KS-105112"], version: 2, etiquette: "version-2" });
    const derniere = api.requetes.filter(({ methode, chemin }) => methode === "POST" && chemin === "/v1/sessions").at(-1);
    assert.deepEqual(derniere?.corps.agent, { type: "agent", id: "agent_faux_banc", version: 2 });
    const a = lireResultat(ecrireResultat(resultat, racine));
    const b = lireResultat(ecrireResultat(epingle, racine));
    const comparaison = comparer(a, b);
    assert.equal(comparaison.type, "reclamations");
    assert.deepEqual(comparaison.reglages, [{ cle: "version", a: 1, b: 2 }]);
    assert.deepEqual(comparaison.gagnes, []);
    assert.deepEqual(comparaison.perdus, []);
    assert.match(resumeDeLaComparaison(comparaison, { a: "reclamations-tout", b: "version-2" }), /^Verdicts justes +75 % +100 % +\+25 pt$/m);
  });

  it("un dossier hors du jeu demandé est refusé avant toute session", async () => {
    const avant = api.requetes.length;
    await assert.rejects(evaluerReclamations({ ...options, jeu: "travail", seulement: ["KS-105112", "KS-999999"] }), /--seulement : KS-999999 hors du jeu travail/);
    assert.equal(api.requetes.length, avant);
    assert.ok(!existsSync(join(racine, "reclamations-travail")));
  });
});

describe("la notation d’une décision et d’un courrier par le code", () => {
  it("le montant au centime, à la française ou en nombre", () => {
    assert.ok(citeLeMontant("remboursement de 139,00 € proposé", 139));
    assert.ok(citeLeMontant("remboursement de **200,46 €**", 200.46));
    assert.ok(citeLeMontant("remboursement de 1 139,00 €", 1139));
    assert.ok(citeLeMontant("montant : 104.90", 104.9));
    assert.ok(!citeLeMontant("remboursement de 1139,00 €", 139));
    assert.ok(!citeLeMontant("remboursement de 278,00 €", 139));
  });

  it("les articles cités, seuls ou en liste", () => {
    assert.deepEqual(articlesCites("- **Article 8 – La réception** : trois jours.\n- Articles 10 et 11, puis art. 9, al. 4."), [8, 9, 10, 11]);
  });

  it("la décision au plan d’Iris Réclamations : le verdict de la première ligne, la décision proposée, les règles", () => {
    const lue = lireDecision(decision("non recevable", "Article 9.", "Aucune.").replace("Verdict : ", "Verdict\u202f:\u00a0"));
    assert.equal(lue.verdict, "non recevable");
    assert.equal(lue.mesure, "- Aucune.");
    assert.equal(lue.regles, "- Article 9.");
    // Le verdict ailleurs que sur la première ligne ne compte pas
    assert.equal(lireDecision(`# Décision\n\nVerdict : recevable\n`).verdict, undefined);
  });

  it("une décision sans montant attendu ne note pas le montant ; une section absente se note fausse", () => {
    const sansMontant = noterDecision({ verdict: "non recevable", articles: [9], montant: null }, { verdict: "non recevable", regles: "Article 9." });
    assert.deepEqual(sansMontant, { ecarts: [], verdictJuste: true, montantJuste: undefined, articlesJustes: true });
    const sansSections = noterDecision({ verdict: "recevable", articles: [8, 11], montant: 139 }, { verdict: "recevable" });
    assert.deepEqual(sansSections.ecarts, ["section « Décision proposée » absente", "articles 8, 11 non cités dans les règles applicables"]);
    assert.deepEqual(noterDecision({ verdict: "recevable", articles: [], montant: null }, {}).ecarts, ["verdict illisible sur la première ligne"]);
  });

  it("le courrier : les mentions manquantes, ou null sans courrier", () => {
    assert.deepEqual(noterCourrier("atelier-lumen", courrier("atelier-lumen")), []);
    assert.equal(noterCourrier("atelier-lumen", undefined), null);
  });
});
