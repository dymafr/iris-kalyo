import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CALCULER_REMBOURSEMENT, calculerRemboursement, executerOutil } from "../src/outils-personnalises.ts";
import { chargerDossier } from "../src/reclamations.ts";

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
