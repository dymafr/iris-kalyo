import assert from "node:assert/strict";
import { test } from "node:test";
import { limiteurDeMessages } from "../src/plafonds.ts";

test("au plus 6 messages par minute et par client, puis le délai à attendre", () => {
  let maintenant = 0;
  const limiter = limiteurDeMessages({ max: 6, fenetre: 60_000 }, () => maintenant);
  for (let i = 0; i < 6; i++) {
    assert.deepEqual(limiter("atelier-lumen/lea"), { accepte: true });
    maintenant += 1000;
  }
  // Le septième, 6 s après le premier : la place se libère dans 54 s
  assert.deepEqual(limiter("atelier-lumen/lea"), { accepte: false, reessayerDans: 54 });
  // Un autre client n’est pas concerné
  assert.deepEqual(limiter("atelier-lumen/noe"), { accepte: true });
  // Une minute après le premier message, il repasse
  maintenant = 60_000;
  assert.deepEqual(limiter("atelier-lumen/lea"), { accepte: true });
});
