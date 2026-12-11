import assert from "node:assert/strict";
import { test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { BETA_FIL, nouveauFil, tourSurLeFil } from "../src/fil-de-messages.ts";

// Une fausse API qui répond en flux : réponse du modèle demandé (ok), d’un
// modèle de repli (repli), ou fil perdu (perdu)
function fausseApi(reponses: Array<"ok" | "repli" | "perdu">) {
  const requetes: Array<{ corps: Record<string, unknown>; betas: string }> = [];
  let n = 0;
  const fetch = async (_adresse: unknown, options?: RequestInit) => {
    const corps = JSON.parse(String(options?.body));
    requetes.push({ corps, betas: new Headers(options?.headers).get("anthropic-beta") ?? "" });
    const reponse = reponses[n++];
    if (reponse === "perdu") {
      const erreur = { type: "error", error: { type: "not_found_error", message: "thread not found", details: { error_code: "thread_not_found" } } };
      return new Response(JSON.stringify(erreur), { status: 404, headers: { "content-type": "application/json" } });
    }
    const id = `msg_${n}`;
    const evenements = [
      { type: "message_start", message: { id, type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `réponse ${n}` } },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 2, ...(reponse === "repli" && { iterations: [{ type: "fallback_message", model: "claude-sonnet-5-5", input_tokens: 1, output_tokens: 2 }] }) },
      },
      { type: "message_stop" },
    ];
    const texte = evenements.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
    return new Response(texte, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { anthropic: new Anthropic({ apiKey: "essai", maxRetries: 0, fetch }), requetes };
}

const requete = { model: "claude-opus-5-5", max_tokens: 100, system: "Tu es Iris.", tools: [] };
const question = (texte: string) => ({ role: "user" as const, content: texte });

test("un fil se crée, se continue avec les seuls nouveaux messages, sans system ni tools", async () => {
  const { anthropic, requetes } = fausseApi(["ok", "ok"]);
  const fil = nouveauFil();
  await tourSurLeFil(anthropic, requete, fil, [question("Bonjour")]);
  await tourSurLeFil(anthropic, requete, fil, [question("Et ensuite ?")]);
  assert.deepEqual(requetes[0]!.corps.thread, { type: "create" });
  assert.equal(requetes[0]!.corps.system, "Tu es Iris.");
  assert.deepEqual(requetes[1]!.corps.thread, { type: "continue", previous_message_id: "msg_1" });
  assert.equal(requetes[1]!.corps.system, undefined);
  assert.equal(requetes[1]!.corps.tools, undefined);
  assert.deepEqual(requetes[1]!.corps.messages, [question("Et ensuite ?")]);
  assert.ok(requetes.every(({ betas }) => betas.includes(BETA_FIL)));
  assert.equal(fil.precedent, "msg_2");
  assert.equal(fil.messages.length, 4);
});

test("un fil perdu (thread_not_found) se recrée avec toute la conversation", async () => {
  const { anthropic, requetes } = fausseApi(["ok", "perdu", "ok"]);
  const fil = nouveauFil();
  await tourSurLeFil(anthropic, requete, fil, [question("Bonjour")]);
  const { rejoue } = await tourSurLeFil(anthropic, requete, fil, [question("Et ensuite ?")]);
  assert.equal(rejoue, true);
  assert.deepEqual(requetes[2]!.corps.thread, { type: "create" });
  assert.equal(requetes[2]!.corps.system, "Tu es Iris.");
  assert.equal((requetes[2]!.corps.messages as unknown[]).length, 3);
  assert.equal(fil.precedent, "msg_3");
});

test("une réponse d’un modèle de repli n’est pas continuée : le tour suivant recrée le fil", async () => {
  const { anthropic, requetes } = fausseApi(["repli", "ok"]);
  const fil = nouveauFil();
  await tourSurLeFil(anthropic, requete, fil, [question("Bonjour")]);
  assert.equal(fil.precedent, null);
  await tourSurLeFil(anthropic, requete, fil, [question("Et ensuite ?")]);
  assert.deepEqual(requetes[1]!.corps.thread, { type: "create" });
  assert.equal((requetes[1]!.corps.messages as unknown[]).length, 3);
  assert.equal(fil.precedent, "msg_2");
});
