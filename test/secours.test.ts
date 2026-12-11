import assert from "node:assert/strict";
import { test } from "node:test";

process.env.IRIS_BASE = ":memory:";
const { lireTransmissions } = await import("../src/conversations.ts");
const { MESSAGE_FIXE, reponseDeSecours } = await import("../src/secours.ts");

test("au plafond de dépenses : un texte fixe, sans API, et la demande part au conseiller", async () => {
  const demande = { boutique: "atelier-lumen", client: "lea", question: "Où en est ma commande ?" };
  assert.equal(await reponseDeSecours(demande, "plafond-depenses"), MESSAGE_FIXE);
  const [transmission] = lireTransmissions("atelier-lumen");
  assert.equal(transmission?.client, "lea");
  assert.equal(transmission?.resume, "Où en est ma commande ?");
});
