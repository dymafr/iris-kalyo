import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { instruire, messageDuDossier } from "../src/agent-gere.ts";
import { demarrerFausseApiAgents } from "../src/fausse-api-agents.ts";
import { consigneMemoire, enregistrerFiche, FICHE, ficheDuDossier, nomMemoire, ressourceMemoire } from "../src/memoire.ts";
import { chargerDossier } from "../src/reclamations.ts";

// La mémoire d’Iris Réclamations : un store par client et par boutique, monté
// dans chaque session de ce client
const premier = chargerDossier("KS-104950");
const retour = chargerDossier("KS-104950-2");

describe("la mémoire du client", () => {
  it("un store par client et par boutique, nommé sans accent ni espace", () => {
    assert.equal(nomMemoire(premier), "historique-atelier-lumen-noe");
    assert.equal(nomMemoire({ boutique: "thes-de-la-brume", client: "Chloé B" }), "historique-thes-de-la-brume-chloe-b");
    assert.equal(nomMemoire(retour), nomMemoire(premier));
  });

  it("le client qui revient sur sa commande ouvre un second dossier", () => {
    assert.equal(retour.id, "KS-104950-2");
    assert.equal(retour.commande, premier.commande);
    const [enTete] = messageDuDossier(retour).content;
    assert.match(enTete?.type === "text" ? enTete.text : "", /^dossier : KS-104950-2$/m);
    const [enTetePremier] = messageDuDossier(premier).content;
    assert.doesNotMatch(enTetePremier?.type === "text" ? enTetePremier.text : "", /^dossier :/m);
  });

  it("une fiche par dossier, que l’agent rédige dans ses sorties", () => {
    assert.equal(ficheDuDossier(retour), "/reclamations/KS-104950-2.md");
    assert.equal(FICHE, "fiche.md");
    assert.match(consigneMemoire(retour), /en lecture seule\. Rédige la fiche de ce dossier dans fiche\.md/);
    assert.ok(consigneMemoire(retour).length <= 4096);
  });

  it("la session reçoit le store en lecture seule", () => {
    assert.deepEqual(ressourceMemoire({ id: "memstore_faux" }, retour), {
      type: "memory_store",
      memory_store_id: "memstore_faux",
      access: "read_only",
      instructions: consigneMemoire(retour),
    });
  });
});

describe("une session avec la mémoire du client, contre une fausse API", () => {
  let api: Awaited<ReturnType<typeof demarrerFausseApiAgents>>;
  let anthropic: Anthropic;
  before(async () => {
    api = await demarrerFausseApiAgents({
      evenements: [
        { type: "agent.tool_use", name: "read", input: { file_path: "/mnt/memory/historique-atelier-lumen-noe/reclamations/KS-104950.md" } },
        { type: "session.status_idle", stop_reason: { type: "end_turn" }, stop_details: null },
      ],
    });
    anthropic = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 });
  });
  after(() => api.fermer());

  it("monte le store après les fichiers du dossier, et affiche son chemin", async () => {
    let sortie = "";
    const rangerDans = join(mkdtempSync(join(tmpdir(), "iris-memoire-")), retour.id);
    await instruire(anthropic, { agent: "agent_faux", environnement: "env_faux" }, retour, {
      memoire: { id: "memstore_faux" },
      rangerDans,
      afficher: (texte) => void (sortie += texte),
    });
    const creation = api.requetes.find((recue) => recue.methode === "POST" && recue.chemin === "/v1/sessions");
    const ressources = creation?.corps.resources as { type: string }[];
    assert.deepEqual(ressources.map(({ type }) => type), ["file", "file", "memory_store"]);
    assert.equal(creation?.corps.title, "Réclamation KS-104950-2");
    assert.match(sortie, /^Mémoire montée sous \/mnt\/memory\/memstore_faux \(lecture seule\)$/m);
    assert.match(sortie, /\[outil : read · \/mnt\/memory\/historique-atelier-lumen-noe\/reclamations\/KS-104950\.md\]/);
  });

  it("la fiche validée entre dans la mémoire, au chemin du dossier, écrite par le code", async () => {
    const memoire = await enregistrerFiche(anthropic, { id: "memstore_faux" }, retour, "Verdict proposé : à compléter.");
    assert.equal(memoire.path, "/reclamations/KS-104950-2.md");
    const ecriture = api.requetes.find((recue) => recue.methode === "POST" && recue.chemin === "/v1/memory_stores/memstore_faux/memories");
    assert.deepEqual(ecriture?.corps, { path: "/reclamations/KS-104950-2.md", content: "Verdict proposé : à compléter." });
  });
});
