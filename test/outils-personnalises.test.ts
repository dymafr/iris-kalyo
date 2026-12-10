import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { CALCULER_REMBOURSEMENT, calculerRemboursement, executerOutil, REMBOURSER, refusDOffice } from "../src/outils-personnalises.ts";
import { chargerDossier } from "../src/reclamations.ts";
import { ouvrirRemboursements } from "../src/remboursements.ts";

// calculer_remboursement contre le back-office : la suspension Halo d’Élise,
// livrée en Corse (12,90 € de livraison), et l’applique de Noé, livrée gratis
const elise = chargerDossier("KS-105006");
const noe = chargerDossier("KS-104950");
const appel = (entree: Record<string, unknown>) => ({ nom: CALCULER_REMBOURSEMENT, entree });

describe("calculer_remboursement", () => {
  it("rembourse l’article au prix payé, et la part de la livraison qui lui revient, au centime", async () => {
    const { contenu, erreur } = await executerOutil(elise, appel({ articles: ["AL-HAL-01"], frais_de_livraison: true, motif: "Suspension arrivée cabossée" }));
    assert.equal(erreur, false);
    assert.equal(
      contenu,
      [
        "Remboursement calculé par le back-office, commande KS-105006 (Suspension arrivée cabossée) :",
        "- AL-HAL-01, Suspension Halo, laiton brossé : 1 × 189,00 € = 189,00 €",
        "- Frais de livraison : 11,46 € (part des articles remboursés sur 12,90 € payés)",
        "Total à rembourser : 200,46 €",
      ].join("\n"),
    );
  });

  it("toute la livraison quand tous les articles sont remboursés, aucune quand la règle ne la rembourse pas", () => {
    assert.equal(calculerRemboursement(elise, { articles: ["AL-HAL-01", "AL-AMP-E27"], frais_de_livraison: true, motif: "m" }).total, 22570);
    assert.equal(calculerRemboursement(elise, { articles: ["AL-HAL-01"], frais_de_livraison: false, motif: "m" }).total, 18900);
    assert.equal(calculerRemboursement(elise, { articles: ["AL-HAL-01", "AL-HAL-01"], frais_de_livraison: false, motif: "m" }).total, 18900);
  });

  it("une livraison offerte ne se rembourse pas", async () => {
    const { contenu } = await executerOutil(noe, appel({ articles: ["AL-SIL-01"], frais_de_livraison: true, motif: "Applique fêlée" }));
    assert.match(contenu, /^- Frais de livraison : aucun, la livraison était offerte$/m);
    assert.match(contenu, /^Total à rembourser : 95,00 €$/m);
  });

  it("une référence absente de la commande, ou une entrée incomplète, rend une erreur à l’agent", async () => {
    assert.deepEqual(await executerOutil(elise, appel({ articles: ["AL-SIL-01"], frais_de_livraison: false, motif: "m" })), {
      contenu: "AL-SIL-01 n’est pas dans la commande KS-105006 : AL-HAL-01, AL-AMP-E27",
      erreur: true,
    });
    assert.deepEqual(await executerOutil(elise, appel({ articles: [], motif: "m" })), {
      contenu: "articles : au moins une référence ; frais_de_livraison : vrai ou faux attendu",
      erreur: true,
    });
    assert.deepEqual(await executerOutil(elise, { nom: "rembourser_tout", entree: {} }), { contenu: "Outil inconnu : rembourser_tout", erreur: true });
  });
});

describe("rembourser", () => {
  const contexte = () => ({ remboursements: ouvrirRemboursements(join(mkdtempSync(join(tmpdir(), "iris-remboursements-")), "iris.sqlite")) });
  const entree = { articles: ["AL-HAL-01"], frais_de_livraison: true, motif: "Suspension arrivée cabossée" };

  it("enregistre le remboursement calculé par le back-office, une seule fois par dossier", async () => {
    const { remboursements } = contexte();
    const premier = await executerOutil(elise, { id: "sevt_1", nom: REMBOURSER, entree }, { remboursements });
    assert.deepEqual(premier, {
      contenu: "Remboursement de 200,46 € accordé par le conseiller et enregistré dans le back-office, commande KS-105006. La boutique l’exécute par le moyen de paiement de la commande.",
      erreur: false,
    });
    assert.deepEqual(
      { ...remboursements.lire("KS-105006"), enregistre_le: "" },
      { dossier: "KS-105006", commande: "KS-105006", montant: 20046, articles: ["AL-HAL-01"], frais_de_livraison: true, motif: "Suspension arrivée cabossée", appel: "sevt_1", enregistre_le: "" },
    );
    // Le même appel relancé rend le même résultat ; un autre est refusé
    assert.deepEqual(await executerOutil(elise, { id: "sevt_1", nom: REMBOURSER, entree }, { remboursements }), premier);
    const second = await executerOutil(elise, { id: "sevt_2", nom: REMBOURSER, entree }, { remboursements });
    assert.equal(second.erreur, true);
    assert.match(second.contenu, /^Le remboursement de ce dossier est déjà enregistré \(200,46 €, le .+\) : il ne se demande qu’une fois\.$/);
  });

  it("se refuse sans le conseiller quand il est déjà enregistré, ou quand l’entrée ne se calcule pas", async () => {
    const { remboursements } = contexte();
    assert.equal(refusDOffice(elise, { nom: REMBOURSER, entree }, { remboursements }), undefined);
    assert.equal(refusDOffice(elise, { nom: REMBOURSER, entree: { ...entree, articles: ["AL-XXX"] } }, { remboursements }), "AL-XXX n’est pas dans la commande KS-105006 : AL-HAL-01, AL-AMP-E27");
    await executerOutil(elise, { id: "sevt_1", nom: REMBOURSER, entree }, { remboursements });
    assert.match(refusDOffice(elise, { nom: REMBOURSER, entree }, { remboursements }) ?? "", /déjà enregistré/);
    // Les autres appels se posent au conseiller
    assert.equal(refusDOffice(elise, { nom: "lister_commandes (kalyo-shop)", entree: {} }, { remboursements }), undefined);
  });
});
