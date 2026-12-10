import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsSessionThread } from "@anthropic-ai/sdk/resources/beta/sessions/threads/threads";
import { coutParModele, lancerNuit } from "../src/deploiement.ts";
import { DEPLOIEMENT_FAUX, demarrerFausseApiNuit } from "../src/fausse-api-nuit.ts";
import type { EvenementFaux } from "../src/fausse-api-agents.ts";
import type { Ligne } from "../src/suivi-session.ts";

// Les nuits chargées : un run de workflow, un Iris Instructeur par dossier.
// La configuration relue telle qu’ant apply l’enverra, puis un run suivi
// contre une fausse API, jusqu’à sa fin et au repos qui la suit
const sansCommentaires = (texte: string) => texte.replace(/^ *#.*\n/gm, "");
const lire = (fichier: string) => {
  const [, entete = "", corps = ""] = readFileSync(fichier, "utf8").replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/) ?? [];
  return { entete: sansCommentaires(entete), corps };
};

describe("le workflow de la nuit", () => {
  const nuit = lire("agents/iris-nuit.md");
  const instructeur = lire("agents/instructeur.md");

  it("Iris Nuit lance des workflows d’Iris Instructeur, et rien d’autre", () => {
    assert.match(nuit.entete, /multiagent:\n {2}type: multiagent_20261001\n {2}subagents: \{type: disabled\}\n {2}workflows:\n {4}type: enabled\n {4}inline_agents: \{type: disabled\}\n {4}predefined_agents: \[\.\/instructeur\.md\]/);
  });

  it("Iris Instructeur : Claude Haiku 5.5, la file et rien d’autre", () => {
    assert.match(instructeur.entete, /^model: claude-haiku-5-5$/m);
    assert.deepEqual([...instructeur.entete.matchAll(/\{name: (\w+), enabled: true/g)].map(([, nom]) => nom), ["read", "write", "glob", "grep"]);
    assert.doesNotMatch(instructeur.entete, /always_ask|multiagent|mcp_servers/);
    assert.match(instructeur.corps, /un seul/);
  });

  it("le prompt : un run au-delà de trois dossiers, deux phases, deux heures, et les échecs au bilan", () => {
    assert.match(nuit.corps, /S’il en reste plus de trois, lance un run de workflow/);
    assert.match(nuit.corps, /Phase « Instruire » : un Iris Instructeur par dossier/);
    assert.match(nuit.corps, /Phase « Contrôler » : relis chaque décision contre le format/);
    assert.match(nuit.corps, /une durée de vie de 2 heures/);
    assert.match(nuit.corps, /Un dossier qui échoue ne fait pas échouer le run/);
  });
});

const outil = (nom: string, chemin: string): EvenementFaux => ({
  type: "agent.tool_use",
  name: nom,
  input: { file_path: `/mnt/memory/file-de-nuit${chemin}` },
  evaluated_permission: "allow",
  evaluation: { type: "always_allow" },
});
const RUN = "wrun_faux_1";
const PHASES = [
  { id: "wrph_instruire", name: "Instruire", description: null },
  { id: "wrph_controler", name: "Contrôler", description: null },
];
const fil = (numero: number): EvenementFaux[] => [
  { type: "session.thread_created", agent_name: "Iris Instructeur", session_thread_id: `sthr_${numero}`, workflow_run_id: RUN },
];
const filTermine = (numero: number): EvenementFaux => ({ type: "session.thread_status_terminated", agent_name: "Iris Instructeur", session_thread_id: `sthr_${numero}` });

describe("un run suivi jusqu’au bout", () => {
  let api: Awaited<ReturnType<typeof demarrerFausseApiNuit>>;
  let client: Anthropic;

  before(async () => {
    api = await demarrerFausseApiNuit({
      // Ce que l’historique montre au lancement : le run est ouvert, et la
      // session passe au repos (end_turn) pendant que ses fils travaillent
      evenements: [
        { type: "session.status_running" },
        outil("glob", "/a-instruire/**/*.md"),
        { type: "workflow_run.created", workflow_run_id: RUN, name: "Nuit du 9 décembre 2026", description: null, phases: PHASES },
        { type: "workflow_run.phase_started", workflow_run_id: RUN, workflow_run_phase_id: "wrph_instruire" },
        ...fil(1),
        ...fil(2),
        ...fil(3),
        ...fil(4),
        { type: "agent.message", content: [{ type: "text", text: "Le run est lancé : quatre dossiers, un instructeur chacun." }] },
        { type: "session.status_idle", stop_reason: { type: "end_turn" } },
      ],
      // Ce qui arrive ensuite, dans le flux : les fils finissent, la phase de
      // contrôle, la fin du run, le bilan, puis le repos final
      suite: [
        filTermine(1),
        filTermine(2),
        filTermine(3),
        { type: "workflow_run.phase_ended", workflow_run_id: RUN, workflow_run_phase_id: "wrph_instruire" },
        { type: "workflow_run.phase_started", workflow_run_id: RUN, workflow_run_phase_id: "wrph_controler" },
        { type: "workflow_run.phase_ended", workflow_run_id: RUN, workflow_run_phase_id: "wrph_controler" },
        { type: "workflow_run.status_ended", workflow_run_id: RUN, result: { type: "completed" } },
        { type: "session.status_running" },
        outil("write", "/bilans/2026-12-09.md"),
        { type: "agent.message", content: [{ type: "text", text: "3 décisions écrites, 1 dossier non couvert." }] },
        { type: "session.status_idle", stop_reason: { type: "end_turn" } },
      ],
      fils: [
        {
          id: "sthr_0",
          agent: { name: "Iris Nuit", model: { id: "claude-opus-5-5" } },
          usage: { input_tokens: 1000, output_tokens: 2000, cache_read_input_tokens: 100_000, cache_creation: { ephemeral_5m_input_tokens: 20_000, ephemeral_1h_input_tokens: 0 } },
        },
        ...[1, 2, 3, 4].map((numero) => ({
          id: `sthr_${numero}`,
          agent: { name: "Iris Instructeur", model: { id: "claude-haiku-5-5" } },
          usage: { input_tokens: 10, output_tokens: 1000, cache_read_input_tokens: 20_000, cache_creation: { ephemeral_5m_input_tokens: 8000, ephemeral_1h_input_tokens: 0 } },
        })),
      ],
    });
    client = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 });
  });
  after(() => api.fermer());

  it("un repos pendant le run n’est pas la fin : le suivi attend la fin du run, puis le repos qui la suit", async () => {
    const lignes: Ligne[] = [];
    const { runs, messages } = await lancerNuit(client, DEPLOIEMENT_FAUX, (ligne) => lignes.push(ligne));
    assert.deepEqual(messages.at(-1), "3 décisions écrites, 1 dossier non couvert.");
    assert.equal(runs.length, 1);
    assert.deepEqual(
      { nom: runs[0]?.nom, phases: [...(runs[0]?.phases.values() ?? [])], fils: runs[0]?.fils, finis: runs[0]?.filsTermines, resultat: runs[0]?.resultat },
      { nom: "Nuit du 9 décembre 2026", phases: ["Instruire", "Contrôler"], fils: 4, finis: 3, resultat: "terminé" },
    );
    const textes = lignes.filter(({ genre }) => genre === "run").map(({ texte }) => texte.trim());
    assert.deepEqual(textes, [
      "[run « Nuit du 9 décembre 2026 » : Instruire, Contrôler]",
      "[phase « Instruire » commencée]",
      "[phase « Instruire » finie]",
      "[phase « Contrôler » commencée]",
      "[phase « Contrôler » finie]",
      "[run « Nuit du 9 décembre 2026 » terminé, 3 fils finis sur 4]",
    ]);
  });

  it("le coût par modèle, recalculé depuis les jetons de chaque fil, écritures en cache comprises", async () => {
    const fils: BetaManagedAgentsSessionThread[] = [];
    for await (const unFil of client.beta.sessions.threads.list("sesn_faux_nuit_1")) fils.push(unFil);
    const couts = coutParModele(fils);
    // Opus 5.5 : 1 000 × 4 + 20 000 × 5 + 100 000 × 0,2 + 2 000 × 20, par million
    assert.equal(couts.get("claude-opus-5-5")?.dollars.toFixed(4), "0.1640");
    // Haiku 5.5, quatre fils : (10 × 0,1 + 8 000 × 0,125 + 20 000 × 0,01 + 1 000 × 0,5) × 4, par million
    assert.deepEqual({ ...couts.get("claude-haiku-5-5"), dollars: couts.get("claude-haiku-5-5")?.dollars.toFixed(6) }, { fils: 4, dollars: "0.006804" });
  });
});
