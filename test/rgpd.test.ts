import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { ouvrirRegistre } from "../conseiller/registre.ts";
import { effacer, inventaire, purger, SESSION_EN_COURS } from "../src/donnees-client.ts";
import { demarrerFausseApi } from "../src/fausse-api.ts";
import { demarrerFausseApiAgents, type ScenarioAgents } from "../src/fausse-api-agents.ts";
import { pseudonyme, secretPseudonymes } from "../src/pseudonyme.ts";
import { enregistrerDossier } from "../src/reclamations.ts";

// Les données d’un client, retrouvées et effacées contre la fausse API des
// agents gérés, et des données locales dans un dossier temporaire : rien
// n’est supprimé chez Anthropic, rien du dépôt n’est touché
const SECRET = "secret-de-test";
process.env.IRIS_PSEUDONYMES_SECRET = SECRET;
const racine = mkdtempSync(join(tmpdir(), "iris-rgpd-"));
process.env.RECLAMATIONS_OUVERTES = join(racine, "reclamations");

const CIBLE = { boutique: "atelier-lumen", client: "essai-rgpd" };
const AUTRE = { boutique: "atelier-lumen", client: "maelle" };
const FILE = "memstore_file_de_nuit";
const vieux = "2026-08-01T10:00:00Z";

// Un dossier ouvert par le chat pour le client d’essai, avec une photo
const dossier = enregistrerDossier(
  { ...CIBLE, commande: "KS-900001", deposeLe: "2026-12-09T09:00:00+01:00", message: "Ma lampe est arrivée cassée.", attendu: "", origine: "chat" },
  [{ nom: "photo.jpg", contenu: Buffer.from("jpeg") }],
);

// Ce qu’Anthropic garde déjà : à lui, et à un autre client
const existants = (): ScenarioAgents["existants"] => ({
  sessions: [
    { id: "sesn_essai_archivee", title: "Réclamation KS-900001", metadata: { ...CIBLE, commande: "KS-900001" }, archived_at: "2026-12-09T12:00:00Z" },
    { id: "sesn_essai_repos", title: "Réclamation KS-900001", metadata: { ...CIBLE, commande: "KS-900001" } },
    { id: "sesn_autre", title: "Réclamation KS-105101", metadata: { ...AUTRE, commande: "KS-105101" } },
    { id: "sesn_nuit", title: "Nuit du 9 décembre", resources: [{ type: "memory_store", memory_store_id: FILE }], archived_at: vieux },
  ],
  coffres: [
    { id: "vlt_essai", display_name: "Réclamation KS-900001", metadata: { ...CIBLE, commande: "KS-900001" }, archived_at: "2026-12-09T12:00:00Z" },
    { id: "vlt_autre", display_name: "Réclamation KS-105101", metadata: { ...AUTRE, commande: "KS-105101" } },
  ],
  stores: [
    { id: "memstore_essai", name: "historique-atelier-lumen-essai-rgpd", metadata: CIBLE },
    { id: "memstore_autre", name: "historique-atelier-lumen-maelle", metadata: AUTRE },
    { id: FILE, name: "file-de-nuit" },
  ],
  fichiers: [
    { id: "file_essai_photo", filename: "photo.jpg" },
    { id: "file_autre", filename: "photo.jpg" },
  ],
  memoires: [
    {
      store: FILE,
      id: "mem_essai_dossier",
      path: "/a-instruire/2026-12-09/KS-900001.md",
      versions: [
        { id: "memver_essai_1", operation: "created", content: "# Dossier KS-900001, première version" },
        { id: "memver_essai_2", operation: "modified", content: "# Dossier KS-900001" },
      ],
    },
    { store: FILE, id: "mem_essai_decision", path: "/instruites/2026-12-09/KS-900001.md", versions: [{ id: "memver_essai_3", operation: "created", content: "Verdict : recevable" }] },
    { store: FILE, id: "mem_autre", path: "/a-instruire/2026-12-07/KS-105101.md", versions: [{ id: "memver_autre", operation: "created", content: "# Dossier KS-105101" }] },
  ],
});

// Les données de Kalyo : la conversation, une transmission, le registre du
// back-office, un remboursement, les sorties du dossier
function donneesLocales() {
  const dossierLocal = mkdtempSync(join(racine, "local-"));
  const base = join(dossierLocal, "iris.sqlite");
  const db = new DatabaseSync(base);
  db.exec(`
    CREATE TABLE messages (id INTEGER PRIMARY KEY, boutique TEXT, client TEXT, role TEXT, texte TEXT);
    CREATE TABLE transmissions (id INTEGER PRIMARY KEY, boutique TEXT, client TEXT, resume TEXT);
    CREATE TABLE remboursements (dossier TEXT PRIMARY KEY, montant INTEGER);
  `);
  const ecrire = db.prepare("INSERT INTO messages (boutique, client, role, texte) VALUES (?, ?, ?, ?)");
  ecrire.run(CIBLE.boutique, CIBLE.client, "user", "Ma lampe est arrivée cassée.");
  ecrire.run(CIBLE.boutique, CIBLE.client, "assistant", "Je transmets à un conseiller.");
  ecrire.run(AUTRE.boutique, AUTRE.client, "user", "Bonjour");
  db.prepare("INSERT INTO transmissions (boutique, client, resume) VALUES (?, ?, ?)").run(CIBLE.boutique, CIBLE.client, "Lampe cassée");
  db.prepare("INSERT INTO remboursements (dossier, montant) VALUES (?, ?)").run(dossier.id, 13900);
  ouvrirRegistre(base).ouvrir({ dossier: dossier.id, session: "sesn_essai_repos", coffre: "vlt_essai", fichiers: ["file_essai_photo"] });
  const sorties = join(dossierLocal, "sorties");
  mkdirSync(join(sorties, dossier.id), { recursive: true });
  writeFileSync(join(sorties, dossier.id, "decision.md"), "Verdict : recevable");
  return { base, sorties, journal: join(dossierLocal, "effacements.jsonl"), db };
}

const nonLectures = (requetes: { methode: string; chemin: string }[]) => requetes.filter(({ methode }) => methode !== "GET");

describe("le pseudonyme d’un client", () => {
  it("opaque, stable, propre au secret et à la boutique", () => {
    const lu = pseudonyme(CIBLE.boutique, CIBLE.client);
    assert.match(lu, /^cli_[0-9a-f]{32}$/);
    assert.equal(lu, pseudonyme(CIBLE.boutique, CIBLE.client, SECRET));
    assert.doesNotMatch(lu, /essai|rgpd|lumen/);
    assert.notEqual(lu, pseudonyme(CIBLE.boutique, CIBLE.client, "un-autre-secret"));
    assert.notEqual(lu, pseudonyme("bivouac-boreal", CIBLE.client));
  });

  it("sans secret, rien ne démarre", () => {
    assert.throws(() => secretPseudonymes({}), /IRIS_PSEUDONYMES_SECRET manque dans \.env/);
    assert.throws(() => secretPseudonymes({ IRIS_PSEUDONYMES_SECRET: "  " }), /IRIS_PSEUDONYMES_SECRET manque/);
  });

  it("le tri d’un message part avec le pseudonyme dans metadata.user_id", async () => {
    const tri = { intention: "produit_abime", numeroCommande: "KS-900001", urgence: "normale", clarification: null, resume: "Lampe cassée" };
    const api = await demarrerFausseApi([{ message: { content: [{ type: "text", text: JSON.stringify(tri) }], stop_reason: "end_turn" } }], { journal: () => {} });
    process.env.ANTHROPIC_BASE_URL = api.url;
    process.env.ANTHROPIC_API_KEY = "cle-factice";
    try {
      const { trier, MODELE_TRI } = await import("../src/tri.ts");
      await trier(CIBLE.boutique, "Ma lampe est arrivée cassée.", [], MODELE_TRI, pseudonyme(CIBLE.boutique, CIBLE.client));
      assert.deepEqual(api.requetes[0]?.corps.metadata, { user_id: pseudonyme(CIBLE.boutique, CIBLE.client) });
      assert.doesNotMatch(JSON.stringify(api.requetes[0]?.corps.metadata), /essai-rgpd/);
    } finally {
      await api.fermer();
    }
  });
});

describe("l’inventaire et l’effacement des données d’un client", () => {
  let api: Awaited<ReturnType<typeof demarrerFausseApiAgents>>;
  let anthropic: Anthropic;
  let local: ReturnType<typeof donneesLocales>;
  before(async () => {
    api = await demarrerFausseApiAgents({ evenements: [], existants: existants() });
    anthropic = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 });
    local = donneesLocales();
  });
  after(() => api.fermer());

  it("retrouve tout ce qui porte ses données, sans rien modifier", async () => {
    const lu = await inventaire(anthropic, CIBLE, { ...local, fileDeNuit: FILE });
    assert.deepEqual(lu.dossiers, [dossier.id]);
    const parGenre = (genre: string) => lu.ressources.filter((ressource) => ressource.genre === genre).map(({ id }) => id).sort();
    assert.deepEqual(parGenre("session"), ["sesn_essai_archivee", "sesn_essai_repos"]);
    assert.deepEqual(parGenre("fichier"), ["file_essai_photo"]);
    assert.deepEqual(parGenre("coffre"), ["vlt_essai"]);
    assert.deepEqual(parGenre("store"), ["memstore_essai"]);
    assert.deepEqual(parGenre("memoire"), ["mem_essai_decision", "mem_essai_dossier"]);
    assert.equal(lu.ressources.find(({ id }) => id === "mem_essai_dossier")?.versions?.length, 2);
    const locales = lu.ressources.filter(({ genre }) => genre === "local").map(({ detail }) => detail);
    assert.deepEqual(locales, [
      "2 messages de sa conversation",
      "1 transmission à un conseiller",
      `le dossier ${dossier.id} au registre du back-office`,
      `les sorties d’Iris Réclamations pour ${dossier.id}`,
      `le dossier ${dossier.id}, ouvert par le chat, et ses pièces jointes`,
    ]);
    // Chaque ressource dit combien de temps Anthropic la garde
    assert.match(lu.ressources.find(({ genre }) => genre === "session")?.conservation ?? "", /jusqu’à la suppression de la session/);
    assert.match(lu.ressources.find(({ genre }) => genre === "memoire")?.conservation ?? "", /30 jours/);
    // La session de nuit et le remboursement restent, avec leur raison
    assert.ok(lu.laisses.some(({ id, raison }) => id === "sesn_nuit" && /plusieurs clients/.test(raison)));
    assert.ok(lu.laisses.some(({ id }) => id.endsWith(`remboursements · ${dossier.id}`)));
    assert.deepEqual(nonLectures(api.requetes), []);
  });

  it("à blanc par défaut : il liste, ne supprime rien et n’écrit pas au journal", async () => {
    const resultat = await effacer(anthropic, CIBLE, { ...local, fileDeNuit: FILE });
    assert.equal(resultat.confirme, false);
    assert.equal(resultat.inventaire.ressources.length, 12);
    assert.deepEqual(nonLectures(api.requetes), []);
    assert.equal(existsSync(local.journal), false);
    assert.ok(existsSync(join(local.sorties, dossier.id)));
  });

  it("avec confirmer : tout part, dans l’ordre, les versions passées sont caviardées, et le journal ne garde que le pseudonyme", async () => {
    const resultat = await effacer(anthropic, CIBLE, { ...local, fileDeNuit: FILE, confirmer: true });
    const ecritures = nonLectures(api.requetes).map(({ methode, chemin }) => `${methode} ${chemin}`);
    assert.deepEqual(ecritures, [
      "DELETE /v1/sessions/sesn_essai_repos",
      "DELETE /v1/sessions/sesn_essai_archivee",
      "DELETE /v1/files/file_essai_photo",
      "DELETE /v1/vaults/vlt_essai",
      "DELETE /v1/memory_stores/memstore_essai",
      "DELETE /v1/memory_stores/memstore_file_de_nuit/memories/mem_essai_dossier",
      "POST /v1/memory_stores/memstore_file_de_nuit/memory_versions/memver_essai_2/redact",
      "POST /v1/memory_stores/memstore_file_de_nuit/memory_versions/memver_essai_1/redact",
      "DELETE /v1/memory_stores/memstore_file_de_nuit/memories/mem_essai_decision",
      "POST /v1/memory_stores/memstore_file_de_nuit/memory_versions/memver_essai_3/redact",
    ]);
    assert.equal(resultat.versionsCaviardees, 3);
    assert.deepEqual(resultat.refus, []);
    assert.deepEqual(resultat.supprimes, { session: 2, fichier: 1, coffre: 1, store: 1, memoire: 2, local: 5 });

    // Il ne reste rien de lui ; l’autre client garde tout
    const apres = await inventaire(anthropic, CIBLE, { ...local, fileDeNuit: FILE });
    assert.deepEqual(apres.ressources, []);
    assert.deepEqual(apres.dossiers, []);
    const autre = await inventaire(anthropic, AUTRE, { ...local, fileDeNuit: FILE });
    assert.deepEqual(autre.ressources.filter(({ genre }) => genre !== "local").map(({ id }) => id).sort(), ["mem_autre", "memstore_autre", "sesn_autre", "vlt_autre"]);
    assert.equal(Number((local.db.prepare("SELECT count(*) AS n FROM messages").get() as { n: number }).n), 1);
    assert.equal(Number((local.db.prepare("SELECT count(*) AS n FROM remboursements").get() as { n: number }).n), 1);

    const journal = readFileSync(local.journal, "utf8").trim().split("\n");
    assert.equal(journal.length, 1);
    const ligne = JSON.parse(journal[0] ?? "{}");
    assert.equal(ligne.client, pseudonyme(CIBLE.boutique, CIBLE.client));
    assert.equal(ligne.session, 2);
    assert.equal(ligne.versions_caviardees, 3);
    assert.doesNotMatch(journal[0] ?? "", /essai-rgpd|KS-900001|lampe/i);
  });
});

describe("une session qui tourne, et la conservation de Kalyo", () => {
  it("une session en cours : signalée à blanc, refusée pour de bon avant toute suppression", async () => {
    const api = await demarrerFausseApiAgents({
      evenements: [],
      existants: {
        sessions: [{ id: "sesn_en_cours", status: "running", metadata: { boutique: "bivouac-boreal", client: "essai-en-cours" } }],
        coffres: [{ id: "vlt_en_cours", metadata: { boutique: "bivouac-boreal", client: "essai-en-cours" } }],
      },
    });
    const anthropic = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 });
    const cible = { boutique: "bivouac-boreal", client: "essai-en-cours" };
    const sansLocal = { base: join(racine, "absente.sqlite"), sorties: join(racine, "aucune"), journal: join(racine, "journal-en-cours.jsonl") };
    try {
      const aBlanc = await effacer(anthropic, cible, sansLocal);
      assert.deepEqual(aBlanc.refus, [{ id: "sesn_en_cours", raison: SESSION_EN_COURS }]);
      await assert.rejects(effacer(anthropic, cible, { ...sansLocal, confirmer: true }), /sesn_en_cours : A running session cannot be deleted/);
      assert.deepEqual(nonLectures(api.requetes), []);
      assert.equal(existsSync(sansLocal.journal), false);
      // La fausse API la refuse aussi
      await assert.rejects(anthropic.beta.sessions.delete("sesn_en_cours"), /A running session cannot be deleted/);
    } finally {
      await api.fermer();
    }
  });

  it("purger : seules les sessions archivées depuis plus de 90 jours, à blanc par défaut", async () => {
    const api = await demarrerFausseApiAgents({
      evenements: [],
      existants: {
        sessions: [
          { id: "sesn_ancienne", archived_at: "2026-08-01T10:00:00Z" },
          { id: "sesn_recente", archived_at: "2026-11-30T10:00:00Z" },
          { id: "sesn_active" },
        ],
      },
    });
    const anthropic = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 });
    const avant = new Date("2026-09-11T00:00:00Z");
    try {
      const aBlanc = await purger(anthropic, { avant });
      assert.deepEqual(aBlanc.sessions.map(({ id }) => id), ["sesn_ancienne"]);
      assert.deepEqual(nonLectures(api.requetes), []);
      await purger(anthropic, { avant, confirmer: true });
      assert.deepEqual(nonLectures(api.requetes).map(({ chemin }) => chemin), ["/v1/sessions/sesn_ancienne"]);
    } finally {
      await api.fermer();
    }
  });
});
