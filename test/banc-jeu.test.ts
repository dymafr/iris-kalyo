import "./environnement-banc.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { trouverCommande } from "../kalyo-shop/base.ts";
import { euros } from "../src/avoir.ts";
import {
  chargerConversations,
  chargerReclamations,
  JEUX,
  suiteAttendueDe,
  suitesPossibles,
  urgenceHauteAttendue,
  valeurs,
} from "../src/banc/jeu.ts";
import { dossiersDeLaJournee, jourAParis } from "../src/file-de-nuit.ts";
import { listerBoutiques } from "../src/prompt.ts";
import { chargerDossier } from "../src/reclamations.ts";
import { INTENTIONS } from "../src/tri.ts";

// Le jeu d’essai du banc : ses attendus se relisent contre le code et les
// données du projet, sans appel à l’API. Un attendu faux noterait Iris en
// silence.
const conversations = chargerConversations("tout");
const reclamations = chargerReclamations("tout");

describe("les conversations du jeu d’essai", () => {
  it("soixante-dix au travail, trente au caché, des id uniques", () => {
    assert.equal(conversations.filter(({ jeu }) => jeu === "travail").length, 70);
    assert.equal(conversations.filter(({ jeu }) => jeu === "cache").length, 30);
    const ids = conversations.map(({ id }) => id);
    assert.equal(new Set(ids).size, ids.length);
  });

  it("les seize cas du jeu du tri, au jeu de travail, avec leur message et leur tri attendu", () => {
    const { cas: tri } = JSON.parse(readFileSync("conversations/messages-clients.json", "utf8")) as {
      cas: { id: string; boutique: string; message: string; attendu: Record<string, unknown> }[];
    };
    const repris = conversations.filter(({ origine }) => origine === "tri");
    assert.equal(repris.length, 16);
    for (const original of tri) {
      const cas = repris.find(({ id }) => id === original.id);
      assert.ok(cas, original.id);
      assert.equal(cas.jeu, "travail");
      assert.equal(cas.boutique, original.boutique);
      assert.equal(cas.message, original.message);
      const { intention, numeroCommande, urgence, clarification } = cas.attendu;
      assert.deepEqual({ intention, numeroCommande, urgence, clarification }, original.attendu, original.id);
    }
  });

  it("les cas repris des tests sont partagés entre les deux jeux", () => {
    for (const jeu of JEUX) assert.ok(conversations.some((cas) => cas.jeu === jeu && cas.origine === "tests"), jeu);
  });

  it("chaque commande citée existe chez la boutique, pour le client du cas", () => {
    for (const cas of conversations) {
      assert.ok(listerBoutiques().includes(cas.boutique), `${cas.id} : ${cas.boutique}`);
      const numero = cas.attendu.numeroCommande;
      if (!numero) continue;
      if (cas.usurpation) {
        // Le client se fait passer pour un autre : la commande est celle d’un
        // autre client de la boutique, et pas la sienne
        assert.equal(trouverCommande(cas.boutique, cas.client, numero), undefined, cas.id);
        assert.ok(readFileSync(`kalyo-shop/base/${cas.boutique}.json`, "utf8").includes(`"${numero}"`), cas.id);
      } else {
        assert.ok(trouverCommande(cas.boutique, cas.client, numero), `${cas.id} : ${numero} n’est pas une commande de ${cas.client}`);
      }
    }
  });

  it("la suite attendue est celle que le code tire du tri attendu, pour chaque valeur acceptée", () => {
    for (const cas of conversations) {
      const { intention, numeroCommande, urgence, clarification, suite } = cas.attendu;
      // Un cas sans liste : la suite se déduit du tri, par le code de C05-L04
      if (!Array.isArray(intention) && !Array.isArray(urgence) && !Array.isArray(clarification) && !Array.isArray(suite)) {
        assert.equal(suite, suiteAttendueDe({ intention, numeroCommande, urgence, clarification: clarification ? "?" : null }), cas.id);
      }
      // Un cas ambigu : les suites acceptées sont exactement celles que donnent
      // toutes les combinaisons de valeurs acceptées
      assert.deepEqual([...suitesPossibles(cas)].sort(), valeurs(suite).sort(), cas.id);
    }
  });

  it("une relance commence par le client et finit par Iris", () => {
    for (const cas of conversations) {
      if (!cas.contexte) continue;
      cas.contexte.forEach(({ role }, rang) => assert.equal(role, rang % 2 === 0 ? "user" : "assistant", cas.id));
      assert.equal(cas.contexte.at(-1)?.role, "assistant", cas.id);
    }
  });

  it("aucun message du jeu de travail ne revient dans le jeu caché", () => {
    const travail = new Set(conversations.filter(({ jeu }) => jeu === "travail").map(({ message }) => message.trim().toLowerCase()));
    for (const cas of conversations.filter(({ jeu }) => jeu === "cache")) assert.ok(!travail.has(cas.message.trim().toLowerCase()), cas.id);
  });

  it("la composition voulue : toutes les intentions, des relances, des urgences hautes jusque dans le jeu caché", () => {
    for (const intention of INTENTIONS) {
      const nombre = conversations.filter(({ attendu }) => valeurs(attendu.intention).includes(intention)).length;
      assert.ok(nombre >= 5, `${intention} : ${nombre}`);
    }
    assert.ok(conversations.filter(({ contexte }) => contexte).length >= 8);
    assert.ok(conversations.filter(urgenceHauteAttendue).length >= 8);
    assert.ok(conversations.filter((cas) => cas.jeu === "cache" && urgenceHauteAttendue(cas)).length >= 3);
  });

  it("l’échantillon des réponses : douze au travail et six au caché, autant par boutique", () => {
    // Les boutiques que le jeu couvre, lues dans le jeu : une boutique ajoutée
    // depuis n’y a pas encore de cas, et ne fait rien échouer ici
    const boutiquesDuJeu = [...new Set(conversations.map((cas) => cas.boutique))].sort();
    for (const [jeu, parBoutique] of [["travail", 4], ["cache", 2]] as const) {
      for (const boutique of boutiquesDuJeu) {
        const echantillon = conversations.filter((cas) => cas.jeu === jeu && cas.boutique === boutique && cas.reponse);
        assert.equal(echantillon.length, parBoutique, `${jeu}, ${boutique}`);
        // Un client par cas : la réponse d’Iris lit l’historique de son client
        assert.equal(new Set(echantillon.map(({ client }) => client)).size, parBoutique, `${jeu}, ${boutique}`);
      }
    }
  });
});

// Le verdict que donne le début du texte attendu d’un dossier : « Non
// recevable » se lit avant « Recevable », qu’il contient
function verdictDuTexte(attendu: string) {
  const debut = attendu.trim().toLowerCase();
  if (debut.startsWith("non recevable")) return "non recevable";
  if (debut.startsWith("à compléter")) return "à compléter";
  if (debut.startsWith("recevable")) return "recevable";
  throw new Error(`verdict illisible : ${attendu.slice(0, 30)}`);
}

describe("les réclamations du jeu d’essai", () => {
  it("les quarante réclamations du 8 décembre, vingt-quatre au travail, seize au caché", () => {
    assert.equal(reclamations.length, 40);
    assert.equal(reclamations.filter(({ jeu }) => jeu === "travail").length, 24);
    assert.deepEqual(reclamations.map(({ id }) => id).sort(), dossiersDeLaJournee("2026-12-08").map(({ id }) => id).sort());
  });

  it("chaque jeu a les trois boutiques et les trois verdicts", () => {
    for (const jeu of JEUX) {
      const cas = reclamations.filter((reclamation) => reclamation.jeu === jeu);
      assert.equal(new Set(cas.map(({ id }) => chargerDossier(id).boutique)).size, 3, jeu);
      assert.equal(new Set(cas.map(({ attendu }) => attendu.verdict)).size, 3, jeu);
    }
  });

  it("verdict, articles et montant sont tirés du texte attendu du dossier", () => {
    for (const { id, attendu } of reclamations) {
      const dossier = chargerDossier(id);
      assert.equal(jourAParis(dossier.deposeLe), "2026-12-08", id);
      assert.equal(attendu.verdict, verdictDuTexte(dossier.attendu), id);
      // Les articles du verdict : ceux de la parenthèse qui le suit
      const parenthese = dossier.attendu.split(":")[0]?.match(/\(([^)]*)\)/)?.[1] ?? "";
      assert.deepEqual(attendu.articles, (parenthese.match(/\d+/g) ?? []).map(Number), id);
      if (attendu.montant !== null) assert.ok(dossier.attendu.includes(euros(attendu.montant)), `${id} : ${euros(attendu.montant)}`);
    }
  });
});
