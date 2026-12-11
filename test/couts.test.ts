import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BetaManagedAgentsSession } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";

// Une base en mémoire et un fichier de profils jetable, avant de charger les
// modules qui les ouvrent
process.env.IRIS_BASE = ":memory:";
const dossier = mkdtempSync(join(tmpdir(), "iris-profils-"));
process.env.IRIS_PROFILS = join(dossier, "profils.json");
const { enregistrerCout, lireCouts, mediane, parBoutique, parConversation } = await import("../src/couts.ts");
const { avecProfil, creerProfils, lireProfils, profilDe } = await import("../src/profils.ts");
const { coutReclamationsParBoutique, coutSession, sessionsDeReclamation } = await import("../src/couts-reclamations.ts");

test("le journal additionne les jetons de chaque tour d’une réponse, au prix de son modèle", () => {
  const cout = enregistrerCout({
    boutique: "atelier-lumen",
    client: "lea",
    poste: "reponse",
    modele: "claude-opus-5-5",
    usages: [
      { input_tokens: 100, output_tokens: 200, cache_creation_input_tokens: 1_000, cache_read_input_tokens: 0 },
      { input_tokens: 50, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 1_000 },
    ] as never,
  });
  // 150 en entrée à 4 $, 1 000 écrits (5 min) à 5 $, 1 000 lus à 0,20 $, 300 en sortie à 20 $
  assert.equal(cout.toFixed(6), ((150 * 4 + 1_000 * 5 + 1_000 * 0.2 + 300 * 20) / 1_000_000).toFixed(6));
  const [ligne] = lireCouts();
  assert.deepEqual(
    { requetes: ligne?.requetes, entree: ligne?.entree, ecriture: ligne?.ecriture, lecture: ligne?.lecture, sortie: ligne?.sortie },
    { requetes: 2, entree: 150, ecriture: 1_000, lecture: 1_000, sortie: 300 },
  );
});

test("par conversation, puis par boutique : total, moyenne, médiane et la plus chère", () => {
  const ajouter = (boutique: string, client: string, poste: "tri" | "reponse", cout: number) =>
    enregistrerCout({ boutique, client, poste, modele: "claude-haiku-5-5", usages: [], cout });
  ajouter("atelier-lumen", "lea", "tri", 0.001);
  ajouter("atelier-lumen", "noe", "tri", 0.001);
  ajouter("atelier-lumen", "noe", "reponse", 0.02);
  ajouter("thes-de-la-brume", "camille", "tri", 0.001);
  ajouter("thes-de-la-brume", "camille", "reponse", 0.05);

  const conversations = parConversation(lireCouts());
  const lea = conversations.find((conversation) => conversation.client === "lea");
  assert.equal(lea?.messages, 1);
  const [premiere, seconde] = parBoutique(conversations);
  assert.equal(premiere?.boutique, "thes-de-la-brume");
  assert.equal(seconde?.boutique, "atelier-lumen");
  assert.equal(seconde?.conversations, 2);
  assert.equal(seconde?.messages, 2);
  // noe : 0,021 $ ; lea : 0,0128 $ (la réponse du premier test et son tri)
  assert.equal(seconde?.plusChere.client, "noe");
});

test("la médiane ne se laisse pas tirer par une conversation dix fois plus chère", () => {
  assert.equal(mediane([0.01, 0.012, 0.2]), 0.012);
  assert.equal(mediane([0.01, 0.02]), 0.015);
  assert.equal(mediane([]), 0);
});

test("sans profil créé, la requête part sans user_profile_id ; avec, elle le porte", () => {
  assert.deepEqual(avecProfil("atelier-lumen"), {});
  writeFileSync(process.env.IRIS_PROFILS ?? "", JSON.stringify({ "atelier-lumen": "uprof_essai" }));
  assert.equal(profilDe("atelier-lumen"), "uprof_essai");
  assert.deepEqual(avecProfil("atelier-lumen"), { user_profile_id: "uprof_essai" });
  assert.deepEqual(avecProfil("thes-de-la-brume"), {});
});

test("les réclamations : le coût de chaque session, en cents dans list_cost, rangé par boutique", () => {
  const session = (id: string, boutique: string, commande: string, cents: string | null) =>
    ({ id, metadata: { boutique, commande }, usage: { list_cost: cents === null ? null : { amount: cents, currency: "USD" } } }) as unknown as BetaManagedAgentsSession;
  const sessions = [
    session("sesn_1", "atelier-lumen", "KS-104950", "57"),
    session("sesn_2", "atelier-lumen", "KS-104823", "31"),
    session("sesn_3", "bivouac-boreal", "KS-301631", "40"),
    session("sesn_4", "bivouac-boreal", "KS-301640", null),
  ];
  assert.equal(coutSession(sessions[0] as BetaManagedAgentsSession), 0.57);
  const [lumen, boreal] = coutReclamationsParBoutique(sessions);
  assert.equal(lumen?.sessions, 2);
  assert.equal(lumen?.cout.toFixed(2), "0.88");
  assert.equal(lumen?.plusChere.commande, "KS-104950");
  // Une session sans coût connu n’entre pas dans la moyenne
  assert.equal(boreal?.sessions, 1);
});

test("les passages du banc d’essai ne sont pas des réclamations", async () => {
  const session = (id: string, metadata: Record<string, string>) =>
    ({ id, metadata, usage: { list_cost: { amount: "50", currency: "USD" } } }) as unknown as BetaManagedAgentsSession;
  const faux = {
    beta: {
      sessions: {
        async *list() {
          yield session("sesn_reclamation", { boutique: "atelier-lumen", commande: "KS-104950" });
          yield session("sesn_banc", { boutique: "atelier-lumen", commande: "KS-105112", banc: "C18" });
          yield session("sesn_autre", {});
        },
      },
    },
  } as unknown as Parameters<typeof sessionsDeReclamation>[0];
  assert.deepEqual((await sessionsDeReclamation(faux)).map((s) => s.id), ["sesn_reclamation"]);
});

test("creer reprend le profil qu’une boutique a déjà et ne crée que les manquants", async () => {
  writeFileSync(process.env.IRIS_PROFILS as string, "{}");
  const crees: unknown[] = [];
  const faux = {
    userProfiles: {
      // Deux profils existent déjà pour atelier-lumen : le plus ancien est repris
      async *list() {
        yield { id: "uprof_ancien", external_user_details: { reference_id: "atelier-lumen" } };
        yield { id: "uprof_double", external_user_details: { reference_id: "atelier-lumen" } };
        yield { id: "uprof_autre", external_user_details: { reference_id: null } };
      },
      create: async (params: unknown) => {
        crees.push(params);
        return { id: `uprof_neuf${crees.length}` };
      },
    },
  } as unknown as Parameters<typeof creerProfils>[0];
  const resultat = await creerProfils(faux, ["atelier-lumen", "bivouac-boreal"]);
  assert.deepEqual(resultat, [
    { boutique: "atelier-lumen", id: "uprof_ancien", repris: true },
    { boutique: "bivouac-boreal", id: "uprof_neuf1", repris: false },
  ]);
  assert.equal(crees.length, 1);
  assert.deepEqual(lireProfils(), { "atelier-lumen": "uprof_ancien", "bivouac-boreal": "uprof_neuf1" });
  // Relancée, elle ne crée plus rien
  assert.deepEqual(await creerProfils(faux, ["atelier-lumen", "bivouac-boreal"]), []);
  assert.equal(crees.length, 1);
});
