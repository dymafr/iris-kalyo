import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { instruire } from "../src/agent-gere.ts";
import { demarrerFausseApiAgents } from "../src/fausse-api-agents.ts";
import { ITERATIONS_MAX, lireGrille, objectifDuDossier } from "../src/grille.ts";
import { listerBoutiques } from "../src/prompt.ts";
import { chargerDossier } from "../src/reclamations.ts";

// La grille de chaque boutique est tirée de ses CGV : chaque article qu’elle
// cite existe dans cgv.md
describe("la grille de chaque boutique", () => {
  for (const boutique of listerBoutiques()) {
    it(`${boutique} : une grille qui juge decision.md et courrier.md, et ne cite que des articles de ses CGV`, () => {
      const grille = lireGrille(boutique);
      assert.match(grille, /^## decision\.md$/m);
      assert.match(grille, /^## courrier\.md$/m);
      assert.match(grille, /« Verdict : recevable », « Verdict : non recevable » ou « Verdict : à compléter »/);
      const cgv = readFileSync(`boutiques/${boutique}/cgv.md`, "utf8");
      const cites = [...grille.matchAll(/articles? (\d+)(?: et (\d+))?/g)].flatMap(([, a, b]) => [a, b].filter(Boolean));
      assert.ok(cites.length > 0);
      for (const numero of cites) assert.match(cgv, new RegExp(`^## Article ${numero} – `, "m"), `article ${numero} absent des CGV de ${boutique}`);
    });
  }

  it("l’objectif d’un dossier : la grille de sa boutique, en texte, trois évaluations au plus", () => {
    const dossier = chargerDossier("KS-203344");
    assert.deepEqual(objectifDuDossier(dossier), {
      type: "user.define_outcome",
      description: "decision.md et courrier.md du dossier KS-203344, conformes aux CGV de Bivouac Boréal.",
      rubric: { type: "text", content: lireGrille("bivouac-boreal") },
      max_iterations: ITERATIONS_MAX,
    });
    assert.equal(ITERATIONS_MAX, 3);
  });
});

describe("une session avec un objectif, contre une fausse API", () => {
  let api: Awaited<ReturnType<typeof demarrerFausseApiAgents>>;
  let anthropic: Anthropic;
  const dossier = chargerDossier("KS-203344");
  before(async () => {
    api = await demarrerFausseApiAgents({
      evenements: [
        { type: "user.define_outcome", outcome_id: "outc_faux" },
        { type: "span.outcome_evaluation_start", outcome_id: "outc_faux", iteration: 0 },
        { type: "span.outcome_evaluation_end", outcome_id: "outc_faux", iteration: 0, result: "needs_revision", explanation: "Le délai n’est pas compté." },
        { type: "span.outcome_evaluation_start", outcome_id: "outc_faux", iteration: 1 },
        { type: "span.outcome_evaluation_end", outcome_id: "outc_faux", iteration: 1, result: "satisfied", explanation: "Tous les critères sont remplis." },
        { type: "session.status_idle", stop_reason: { type: "end_turn" }, stop_details: null },
      ],
    });
    anthropic = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 });
  });
  after(() => api.fermer());

  it("envoie le dossier puis l’objectif, et affiche chaque évaluation du correcteur", async () => {
    let sortie = "";
    const resultat = await instruire(anthropic, { agent: "agent_faux", environnement: "env_faux" }, dossier, {
      objectif: objectifDuDossier(dossier),
      rangerDans: join(mkdtempSync(join(tmpdir(), "iris-grille-")), dossier.id),
      afficher: (texte) => void (sortie += texte),
    });
    const envoi = api.requetes.find((recue) => recue.methode === "POST" && recue.chemin.endsWith("/events"));
    assert.deepEqual((envoi?.corps.events as { type: string }[]).map(({ type }) => type), ["user.message", "user.define_outcome"]);
    assert.deepEqual(resultat.evaluations.map(({ numero, resultat: verdict }) => `${numero} ${verdict}`), ["1 needs_revision", "2 satisfied"]);
    assert.match(sortie, /^\[correcteur : évaluation 1, à reprendre\]\n {2}│ Le délai n’est pas compté\.$/m);
    assert.match(sortie, /^Correcteur : satisfait à l’évaluation 2$/m);
  });
});
