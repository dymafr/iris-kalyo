import assert from "node:assert/strict";
import { test } from "node:test";
import { calculerCout } from "../src/cout.ts";

test("une recherche web coûte 0,01 $, en plus des jetons de la réponse", () => {
  const jetons = { input_tokens: 10_000, output_tokens: 500 };
  const sansRecherche = calculerCout("claude-opus-5-5", jetons);
  assert.equal(sansRecherche, (10_000 * 4 + 500 * 20) / 1_000_000);
  const avecDeux = calculerCout("claude-opus-5-5", { ...jetons, server_tool_use: { web_search_requests: 2 } });
  assert.equal(avecDeux.toFixed(6), (sansRecherche + 0.02).toFixed(6));
});

test("une compaction est comptée dans usage.iterations : l’usage de tête est à zéro", () => {
  const usage = {
    input_tokens: 0,
    output_tokens: 0,
    iterations: [{ type: "compaction", input_tokens: 3_000, output_tokens: 300 }],
  };
  assert.equal(calculerCout("claude-opus-5-5", usage).toFixed(6), ((3_000 * 4 + 300 * 20) / 1_000_000).toFixed(6));
});

test("le fast mode coûte le double, cache compris ; un modèle sans fast mode est refusé", () => {
  const usage = { input_tokens: 100, output_tokens: 200, cache_read_input_tokens: 25_000, cache_creation_input_tokens: 0 };
  const standard = calculerCout("claude-opus-5-5", usage);
  assert.equal(calculerCout("claude-opus-5-5", { ...usage, speed: "fast" }).toFixed(6), (standard * 2).toFixed(6));
  assert.equal(calculerCout("claude-opus-5-5", { ...usage, speed: "standard" }), standard);
  assert.throws(() => calculerCout("claude-haiku-5-5", { ...usage, speed: "fast" }), /fast mode/);
});
