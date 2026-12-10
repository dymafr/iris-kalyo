import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { trouverCommande } from "../kalyo-shop/base.ts";
import { joursEntre, joursOuvresEntre } from "../kalyo-shop/dates.ts";
import { dossiersDeLaJournee, jourAParis } from "../src/file-de-nuit.ts";

// Les réclamations déposées pour la nuit : chacune a sa commande dans le
// back-office, et ses dates se tiennent avec les CGV de sa boutique
const JOURNEES: Record<string, number> = { "2026-12-07": 3, "2026-12-08": 40, "2026-12-09": 3, "2026-12-10": 3 };
const dossiers = Object.keys(JOURNEES).flatMap(dossiersDeLaJournee);
const commandeDe = (dossier: (typeof dossiers)[number]) => {
  const commande = trouverCommande(dossier.boutique, dossier.client, dossier.commande);
  assert.ok(commande, `${dossier.id} : commande introuvable pour ${dossier.client}`);
  return commande;
};
const livraisonDe = (dossier: (typeof dossiers)[number]) =>
  commandeDe(dossier).colis?.evenements.find(({ statut }) => statut === "livree")?.le.slice(0, 10);

// La livraison offerte au-delà d’un seuil, sinon le tarif (CGV, articles 7, 7 et 5)
const FRAIS: Record<string, (montant: number, mode: string) => number> = {
  "atelier-lumen": (montant) => (montant >= 80 ? 0 : 6.9),
  "bivouac-boreal": (montant, mode) => (montant >= 60 ? 0 : mode.includes("relais") ? 4.9 : 6.9),
  "thes-de-la-brume": (montant) => (montant >= 45 ? 0 : 5.9),
};

const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

describe("les réclamations de la file de nuit", () => {
  it("chaque journée a ses dossiers, sans ceux du chat ni ceux qui reviennent sur une commande", () => {
    for (const [journee, nombre] of Object.entries(JOURNEES)) assert.equal(dossiersDeLaJournee(journee).length, nombre, journee);
    // KS-104950-2, déposé le 7 décembre, revient sur la commande de Noé
    assert.ok(!dossiersDeLaJournee("2026-12-07").some(({ id }) => id === "KS-104950-2"));
  });

  it("le 8 décembre, une nuit chargée : 17 dossiers chez Atelier Lumen, 13 chez Bivouac Boréal, 10 chez Thés de la Brume", () => {
    const parBoutique = Object.groupBy(dossiersDeLaJournee("2026-12-08"), ({ boutique }) => boutique);
    assert.deepEqual(
      Object.fromEntries(Object.entries(parBoutique).map(([boutique, liste]) => [boutique, liste?.length])),
      { "atelier-lumen": 17, "bivouac-boreal": 13, "thes-de-la-brume": 10 },
    );
  });

  it("chaque dossier a sa commande, au bon total, et ses pièces existent", () => {
    for (const dossier of dossiers) {
      const commande = commandeDe(dossier);
      const montant = commande.articles.reduce((somme, { prix, quantite }) => somme + Math.round(prix * 100) * quantite, 0);
      assert.equal(Math.round(commande.livraison.prix * 100), Math.round((FRAIS[dossier.boutique]?.(montant / 100, commande.livraison.mode) ?? NaN) * 100), dossier.id);
      assert.equal(Math.round(commande.total * 100), montant + Math.round(commande.livraison.prix * 100), dossier.id);
      for (const piece of dossier.pieces) assert.ok(existsSync(piece), `${dossier.id} : ${piece}`);
      assert.match(dossier.attendu, /^(Recevable|Non recevable|À compléter)/, dossier.id);
    }
  });

  it("le suivi précède le dépôt, et la livraison citée est celle du suivi", () => {
    for (const dossier of dossiers) {
      const commande = commandeDe(dossier);
      const dates = commande.colis?.evenements.map(({ le }) => le) ?? [];
      assert.deepEqual(dates, [...dates].sort(), dossier.id);
      assert.ok(commande.passeeLe <= (dates[0] ?? "").slice(0, 10), dossier.id);
      assert.ok(new Date(dates.at(-1) ?? 0) < new Date(dossier.deposeLe), dossier.id);
      const citee = dossier.attendu.match(/(?:livrée?s?|reçue?s?|retirée) le \p{L}+ (\d+)(?:er)? (\p{L}+)/u);
      const livree = livraisonDe(dossier);
      if (citee && livree) assert.equal(`${Number(citee[1])} ${citee[2]}`, `${Number(livree.slice(8))} ${MOIS[Number(livree.slice(5, 7)) - 1]}`, dossier.id);
    }
  });

  it("chaque article cité existe dans les CGV de la boutique", () => {
    for (const dossier of dossiers) {
      const cgv = readFileSync(`boutiques/${dossier.boutique}/cgv.md`, "utf8");
      for (const [, liste = ""] of dossier.attendu.matchAll(/articles? ((?:\d+(?:, | et )?)+)/g)) {
        for (const numero of liste.match(/\d+/g) ?? []) assert.match(cgv, new RegExp(`^## Article ${numero} `, "m"), `${dossier.id} : article ${numero}`);
      }
    }
  });

  it("les délais tiennent avec le verdict attendu", () => {
    // Un dommage se signale dans un délai compté depuis la livraison ; une
    // rétractation aussi ; un retard se compte depuis la date prévue
    const DOMMAGE: Record<string, [string, (debut: string, fin: string) => number, number]> = {
      "atelier-lumen": ["8", joursOuvresEntre, 3],
      "bivouac-boreal": ["8", joursEntre, 7],
      "thes-de-la-brume": ["6", joursEntre, 7],
    };
    const RETRACTATION: Record<string, [string, number]> = { "atelier-lumen": ["9", 30], "bivouac-boreal": ["9", 60], "thes-de-la-brume": ["7", 14] };
    for (const dossier of dossiers) {
      const commande = commandeDe(dossier);
      const depot = jourAParis(dossier.deposeLe);
      const livree = livraisonDe(dossier);
      // Le verdict et son article, quand l’attendu les donne seuls
      const [, verdict = "", article = ""] = dossier.attendu.match(/^(Recevable|Non recevable)(?: en l’état)? \(article (\d+)\)/) ?? [];
      const [dommage, compter, limite] = DOMMAGE[dossier.boutique] ?? ["", joursEntre, 0];
      const [retractation, delai] = RETRACTATION[dossier.boutique] ?? ["", 0];
      if (article === dommage && livree) {
        assert.equal(compter(livree, depot) <= limite, verdict === "Recevable", dossier.id);
      } else if (article === retractation && livree && verdict === "Recevable") {
        assert.ok(joursEntre(livree, depot) <= delai, dossier.id);
      } else if (article === "7" && dossier.boutique !== "thes-de-la-brume" && commande.colis) {
        // Un retard : pas de livraison, et le seuil de sept jours ouvrés
        assert.equal(livree, undefined, dossier.id);
        const retard = joursOuvresEntre(commande.colis.prevueLe, depot);
        const seuil = dossier.boutique === "bivouac-boreal" ? retard > 7 : retard >= 7;
        assert.equal(seuil, verdict === "Recevable", dossier.id);
      }
    }
  });
});
