import assert from "node:assert/strict";
import { test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { calculerCout } from "../src/cout.ts";
import { ajouterResultat, MODELE_ANALYSE, nouveauBilan, requeteAnalyse, sansArticle } from "../src/lots.ts";
import { genererMois, MOTIFS } from "../src/mois.ts";

test("le mois simulé : dix mille conversations, toujours les mêmes, sur les trois boutiques", () => {
  const mois = genererMois();
  assert.equal(mois.length, 10_000);
  assert.deepEqual(genererMois(5), mois.slice(0, 5));
  assert.equal(new Set(mois.map((conversation) => conversation.id)).size, 10_000);
  assert.deepEqual(new Set(mois.map((conversation) => conversation.boutique)), new Set(["atelier-lumen", "bivouac-boreal", "thes-de-la-brume"]));
  for (const motif of MOTIFS) assert.ok(mois.some((conversation) => conversation.motifEcrit === motif), motif);
  // custom_id : 64 caractères au plus, lettres, chiffres, - et _
  assert.ok(mois.every((conversation) => /^[a-zA-Z0-9_-]{1,64}$/.test(conversation.id)));
});

test("une requête du lot : Claude Haiku 5.5, le prompt en cache une heure, la sortie au schéma", () => {
  const [conversation] = genererMois(1);
  assert.ok(conversation);
  const requete = requeteAnalyse(conversation);
  assert.equal(requete.custom_id, conversation.id);
  assert.equal(requete.params.model, MODELE_ANALYSE);
  const [systeme] = requete.params.system as Anthropic.TextBlockParam[];
  assert.deepEqual(systeme?.cache_control, { type: "ephemeral", ttl: "1h" });
  assert.equal(requete.params.output_config?.format?.type, "json_schema");
  assert.match(String(requete.params.messages[0]?.content), /^<conversation>\nClient : /);
});

test("un lot coûte moitié prix, cache compris", () => {
  const usage = { input_tokens: 120, output_tokens: 40, cache_read_input_tokens: 600, cache_creation_input_tokens: 0 };
  assert.equal(calculerCout(MODELE_ANALYSE, usage, { lot: true }), calculerCout(MODELE_ANALYSE, usage) / 2);
});

test("le bilan compte les raisons, les conseillers, les « autre » précisés et les requêtes sans résultat", () => {
  const [lea, noe] = genererMois(2);
  assert.ok(lea && noe);
  const reussi = (id: string, raison: object) =>
    ({
      custom_id: id,
      result: {
        type: "succeeded",
        message: {
          content: [{ type: "text", text: JSON.stringify(raison) }],
          usage: { input_tokens: 100, output_tokens: 30, cache_read_input_tokens: 700, cache_creation_input_tokens: 0 },
        },
      },
    }) as unknown as Anthropic.Messages.MessageBatchIndividualResponse;
  const bilan = nouveauBilan();
  ajouterResultat(bilan, reussi(lea.id, { raison: lea.motifEcrit, conseiller: true, produit: "La lampe Dune", precision: null }), lea);
  ajouterResultat(bilan, reussi(noe.id, { raison: "autre", conseiller: false, produit: null, precision: "Livraison en Suisse" }), noe);
  ajouterResultat(bilan, { custom_id: "x", result: { type: "expired" } } as Anthropic.Messages.MessageBatchIndividualResponse, undefined);
  assert.equal(bilan.analysees, 2);
  assert.equal(bilan.enErreur, 1);
  assert.equal(bilan.conseiller, 1);
  assert.equal(bilan.parRaison.autre, noe.motifEcrit === "autre" ? 2 : 1);
  assert.deepEqual(bilan.precisions, { "livraison en suisse": 1 });
  assert.ok(bilan.accord >= 1);
  assert.equal(bilan.coutLot.toFixed(8), (bilan.coutDirect / 2).toFixed(8));
});

test("un produit compte une fois, quel que soit son article", () => {
  assert.equal(sansArticle("la lampe Dune"), "lampe Dune");
  assert.equal(sansArticle("Ma lampe dune"), "lampe dune");
  assert.equal(sansArticle("l'oolong Grand Large"), "oolong Grand Large");
  assert.equal(sansArticle("une applique Sillage"), "applique Sillage");
  assert.equal(sansArticle("Sencha de la Brume"), "Sencha de la Brume");
});
