import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { instruire } from "../src/agent-gere.ts";
import { demarrerFausseApiAgents } from "../src/fausse-api-agents.ts";
import { chargerDossier } from "../src/reclamations.ts";

// Le flux principal d’une session ne montre des sous-agents que leurs échanges
// avec l’agent : la tâche confiée, puis le rapport
describe("une session avec des sous-agents, contre une fausse API", () => {
  let api: Awaited<ReturnType<typeof demarrerFausseApiAgents>>;
  let anthropic: Anthropic;
  const dossier = chargerDossier("KS-301536");
  before(async () => {
    api = await demarrerFausseApiAgents({
      evenements: [
        { type: "session.thread_created", session_thread_id: "sthr_faux_1", agent_name: "Iris Photos" },
        { type: "agent.thread_message_sent", to_session_thread_id: "sthr_faux_1", to_agent_name: "Iris Photos", content: [{ type: "text", text: "Examine /mnt/session/uploads/dossier/pieces/boite-the-cabossee.jpg" }] },
        { type: "agent.thread_message_received", from_session_thread_id: "sthr_faux_1", from_agent_name: "Iris Photos", content: [{ type: "text", text: `## boite-the-cabossee.jpg\n${"Couvercle enfoncé. ".repeat(12)}` }] },
        { type: "session.status_idle", stop_reason: { type: "end_turn" }, stop_details: null },
      ],
    });
    anthropic = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 });
  });
  after(() => api.fermer());

  it("affiche la tâche confiée et le début du rapport, chacun sur une ligne", async () => {
    let sortie = "";
    await instruire(anthropic, { agent: "agent_faux", environnement: "env_faux" }, dossier, {
      rangerDans: join(mkdtempSync(join(tmpdir(), "iris-sous-agents-")), dossier.id),
      afficher: (texte) => void (sortie += texte),
    });
    assert.match(sortie, /^\[→ Iris Photos : Examine \/mnt\/session\/uploads\/dossier\/pieces\/boite-the-cabossee\.jpg\]$/m);
    const rapport = sortie.split("\n").find((ligne) => ligne.startsWith("[← Iris Photos : "));
    assert.ok(rapport?.startsWith("[← Iris Photos : ## boite-the-cabossee.jpg Couvercle enfoncé."));
    assert.ok(rapport?.endsWith("…]"));
  });
});
