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
