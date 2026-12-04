import assert from "node:assert/strict";
import { test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { calculerCout } from "../src/cout.ts";
import { estPassagere, messageDePanne } from "../src/pannes.ts";

// Une erreur de l’API, construite comme le SDK la construit à partir d’une réponse
const erreur = (statut: number, type: string) =>
  Anthropic.APIError.generate(statut, { type: "error", error: { type, message: type } }, undefined, new Headers());

test("une panne passagère : réessayer suffira", () => {
  assert.ok(erreur(529, "overloaded_error") instanceof Anthropic.OverloadedError);
  for (const panne of [
    erreur(529, "overloaded_error"),
    erreur(500, "api_error"),
    erreur(429, "rate_limit_error"),
    new Anthropic.APIConnectionTimeoutError(),
    // En plein flux : pas de statut, seulement un type
    new Anthropic.APIError(undefined, { type: "error", error: { type: "overloaded_error" } }, undefined, undefined),
  ]) {
    assert.ok(estPassagere(panne), panne.message);
    assert.match(messageDePanne(panne), /très sollicitée/);
  }
});

test("le reste vient de notre code ou de notre compte", () => {
  for (const panne of [erreur(400, "invalid_request_error"), erreur(401, "authentication_error"), new Error("bug")]) {
    assert.equal(estPassagere(panne), false);
    assert.match(messageDePanne(panne), /indisponible/);
  }
});

test("le coût d’une réponse après un repli : chaque tentative au prix de son modèle", () => {
  const tentative = { cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const cout = calculerCout("claude-opus-5-5", {
    input_tokens: 1_000_000,
    output_tokens: 0,
    iterations: [
      { ...tentative, type: "message", model: "claude-opus-5-5", input_tokens: 1_000_000, output_tokens: 0 },
      { ...tentative, type: "fallback_message", model: "claude-opus-4-8", input_tokens: 1_000_000, output_tokens: 0 },
    ],
  });
  assert.equal(cout, 4 + 5);
});
