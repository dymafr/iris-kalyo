import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { BetaManagedAgentsSession } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";

// Une base en mémoire, avant de charger les modules qui l’ouvrent
process.env.IRIS_BASE = ":memory:";
const { chargerBoutique } = await import("../src/boutiques.ts");
const { dansLeMois, facturer, fenetreDuMois, montant, rapprocher, repartir } = await import("../src/facture.ts");
const { FICHIER_SIMULATION, journalSimule, lireSimulation, sessionsSimulees } = await import("../src/simulation-facturation.ts");
const { enCents } = await import("../src/facture.ts");

const lumen = { slug: "atelier-lumen", ...chargerBoutique("atelier-lumen") };

const session = (cents: number | null, metadata: Record<string, string>, deployment_id: string | null = null) =>
  ({ id: `sesn_${Math.random()}`, created_at: "2026-11-10T10:00:00Z", metadata, deployment_id, usage: { list_cost: cents === null ? null : { amount: String(cents), currency: "USD" } } }) as unknown as BetaManagedAgentsSession;

const ligneChat = (poste: "tri" | "reponse", cout: number, client = "lea") =>
  ({ boutique: "atelier-lumen", client, poste, modele: "claude-opus-5-5", requetes: 1, entree: 0, ecriture: 0, lecture: 0, sortie: 0, cout, quand: "2026-11-10 10:00:00" });

describe("le mois de la facture", () => {
  test("un mois en UTC, décembre compris", () => {
    assert.deepEqual(fenetreDuMois("2026-11"), { debut: "2026-11-01T00:00:00Z", fin: "2026-12-01T00:00:00Z" });
    assert.deepEqual(fenetreDuMois("2026-12"), { debut: "2026-12-01T00:00:00Z", fin: "2027-01-01T00:00:00Z" });
    assert.throws(() => fenetreDuMois("2026-13"), /n’existe pas/);
    assert.throws(() => fenetreDuMois("novembre"), /AAAA-MM/);
  });

  test("le 30 à 23 h 59 est dans le mois, le 1er du suivant à minuit n’y est plus", () => {
    const novembre = fenetreDuMois("2026-11");
    assert.equal(dansLeMois("2026-11-01 00:00:00", novembre), true);
    assert.equal(dansLeMois("2026-11-30 23:59:59", novembre), true);
    assert.equal(dansLeMois("2026-12-01 00:00:00", novembre), false);
    assert.equal(dansLeMois("2026-10-31T23:59:59Z", novembre), false);
  });
});

describe("la facture d’une boutique", () => {
  test("le coût de la nuit se partage sans perdre ni créer un cent", () => {
    assert.deepEqual(repartir(100, { a: 1, b: 1, c: 1 }), { a: 34, b: 33, c: 33 });
    const parts = repartir(1_017, { "atelier-lumen": 61, "bivouac-boreal": 47, "thes-de-la-brume": 26 });
    assert.equal(Object.values(parts).reduce((somme, part) => somme + part, 0), 1_017);
  });

  test("une boutique sans consommation paie le forfait seul", () => {
    const facture = facturer(lumen, { mois: "2026-11", chat: [], sessions: [], deploiementNuit: "depl_nuit", dossiersDeNuit: {} });
    assert.deepEqual(facture.lignes.map((ligne) => ligne.cents), [0, 0, 0]);
    assert.equal(facture.margeCents, 0);
    assert.equal(facture.totalCents, facture.forfaitCents);
    assert.equal(montant(facture.totalCents), "49,00 $");
  });

  test("les lignes font le coût, et le coût, la marge et le forfait font le total", () => {
    const facture = facturer(lumen, {
      mois: "2026-11",
      // 0,004 + 0,004 : 0,008 $, arrondi à 1 cent une seule fois, sur le poste
      chat: [ligneChat("tri", 0.0002), ligneChat("reponse", 0.004), ligneChat("tri", 0.0002, "noe"), ligneChat("reponse", 0.0036, "noe")],
      sessions: [
        session(57, { boutique: "atelier-lumen" }),
        session(31, { boutique: "atelier-lumen" }),
        session(null, { boutique: "atelier-lumen" }),
        session(40, { boutique: "bivouac-boreal" }),
        session(90, { boutique: "atelier-lumen", banc: "passage-1" }),
        session(300, {}, "depl_nuit"),
      ],
      deploiementNuit: "depl_nuit",
      dossiersDeNuit: { "atelier-lumen": 2, "bivouac-boreal": 1 },
    });
    assert.deepEqual(
      facture.lignes.map((ligne) => [ligne.libelle, ligne.cents]),
      [
        ["Chat : 2 conversations, 2 messages", 1],
        // Le banc et l’autre boutique n’y sont pas ; la session sans coût est comptée
        ["Réclamations : 3 sessions", 88],
        ["Nuit : 2 dossiers sur 3, 1 exécution", 200],
      ],
    );
    assert.equal(facture.sansCout, 1);
    assert.equal(facture.coutCents, 289);
    assert.equal(facture.margeCents, Math.round(289 * 0.3));
    assert.equal(facture.totalCents, 289 + 87 + 4_900);
  });

  test("une session encore en cours n’a pas de coût définitif : elle est signalée, pas facturée", () => {
    const enCours = { ...session(40, { boutique: "atelier-lumen" }), status: "running" } as BetaManagedAgentsSession;
    const facture = facturer(lumen, { mois: "2026-11", chat: [], sessions: [session(57, { boutique: "atelier-lumen" }), enCours], deploiementNuit: "depl_nuit", dossiersDeNuit: {} });
    assert.equal(facture.sansCout, 1);
    assert.equal(facture.lignes.find((ligne) => ligne.poste === "reclamations")?.cents, 57);
  });

  test("le rapprochement : l’écart est ce qu’aucune boutique ne paie", () => {
    const facture = facturer(lumen, { mois: "2026-11", chat: [], sessions: [session(57, { boutique: "atelier-lumen" })], deploiementNuit: "d", dossiersDeNuit: {} });
    assert.deepEqual(rapprocher([facture], 147), { attribueCents: 57, espaceCents: 147, ecartCents: 90 });
  });
});

describe("le mois simulé", () => {
  test("le fichier du dépôt est celui que la graine redonne", () => {
    assert.deepEqual(lireSimulation(), JSON.parse(JSON.stringify(sessionsSimulees())), `${FICHIER_SIMULATION} : npm run facture -- --ecrire-simulation`);
  });

  // Le chat du mois simulé vient du mois de conversations et des prix du
  // projet : si l’un change, les chiffres de la facture changent, et ce test le dit
  test("le chat du mois simulé : mêmes conversations, même coût", () => {
    const journal = journalSimule();
    const parBoutique = (slug: string) => {
      const lignes = journal.filter((ligne) => ligne.boutique === slug);
      return [new Set(lignes.map((ligne) => ligne.client)).size, enCents(lignes.reduce((total, ligne) => total + ligne.cout, 0))];
    };
    assert.deepEqual(parBoutique("atelier-lumen"), [4553, 6805]);
    assert.deepEqual(parBoutique("bivouac-boreal"), [3413, 5090]);
    assert.deepEqual(parBoutique("thes-de-la-brume"), [2034, 3045]);
  });
});
