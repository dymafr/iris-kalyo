import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { creerConseiller } from "../conseiller/app.ts";
import { ouvrirRegistre } from "../conseiller/registre.ts";
import { demarrerFausseApiAgents } from "../src/fausse-api-agents.ts";
import { ouvrirRemboursements } from "../src/remboursements.ts";

// L’écran Réclamations du back-office contre une fausse API des agents
// gérés : la base et les sorties dans un dossier temporaire
const temporaire = mkdtempSync(join(tmpdir(), "iris-conseiller-"));
const BASE = join(temporaire, "iris.sqlite");
const SORTIES = join(temporaire, "sorties");
const DOSSIER = "KS-104950";
const FICHE = "# KS-104950\nApplique Sillage fêlée : remboursement proposé, 95,00 €.";

// Une ligne d’un flux Server-Sent Events
interface EvenementSse {
  id?: string;
  event: string;
  data: unknown;
}

// Lit le flux d’une réclamation jusqu’à ce que `assez` le dise
async function lireSse(url: string, assez: (recus: EvenementSse[]) => boolean, entetes: Record<string, string> = {}) {
  const arret = new AbortController();
  const reponse = await fetch(url, { headers: entetes, signal: arret.signal });
  assert.equal(reponse.headers.get("content-type"), "text/event-stream; charset=utf-8");
  const recus: EvenementSse[] = [];
  let tampon = "";
  const decodeur = new TextDecoder();
  for await (const morceau of reponse.body as unknown as AsyncIterable<Uint8Array>) {
    tampon += decodeur.decode(morceau, { stream: true });
    let fin: number;
    while ((fin = tampon.indexOf("\n\n")) !== -1) {
      const bloc = tampon.slice(0, fin);
      tampon = tampon.slice(fin + 2);
      const champs = Object.fromEntries(bloc.split("\n").map((ligne) => [ligne.slice(0, ligne.indexOf(":")), ligne.slice(ligne.indexOf(":") + 2)]));
      if (champs.event) recus.push({ id: champs.id, event: champs.event, data: JSON.parse(champs.data ?? "null") });
    }
    if (assez(recus)) break;
  }
  arret.abort();
  return recus;
}

describe("le back-office du conseiller", () => {
  let api: Awaited<ReturnType<typeof demarrerFausseApiAgents>>;
  let anthropic: Anthropic;
  const journal: string[] = [];
  const demarrer = async () => {
    const conseiller = await creerConseiller({
      anthropic,
      registre: ouvrirRegistre(BASE),
      remboursements: ouvrirRemboursements(BASE),
      identifiants: () => ({ agent: "agent_faux", environnement: "env_faux" }),
      sorties: SORTIES,
      journal: (ligne) => journal.push(ligne),
    });
    await conseiller.reprendre();
    await conseiller.app.listen({ port: 0, host: "127.0.0.1" });
    return { ...conseiller, url: `http://127.0.0.1:${(conseiller.app.server.address() as AddressInfo).port}` };
  };
  let premier: Awaited<ReturnType<typeof demarrer>>;

  before(async () => {
    api = await demarrerFausseApiAgents({
      sorties: [
        { nom: "decision.md", contenu: "Verdict : recevable" },
        { nom: "courrier.md", contenu: "Bonjour Noé,\n\nnous vous proposons le remboursement." },
        { nom: "fiche.md", contenu: FICHE },
      ],
      evenements: [
        { type: "session.status_running" },
        { type: "agent.tool_use", name: "bash", input: { command: "pdftotext -layout facture.pdf -" }, evaluated_permission: "allow", evaluation: { type: "always_allow" } },
        { type: "agent.message", content: [{ type: "text", text: "La facture confirme l’applique Sillage." }] },
        { type: "agent.message", content: [{ type: "text", text: "Décision écrite." }] },
        { type: "session.status_idle", stop_reason: { type: "end_turn" }, stop_details: null },
      ],
    });
    anthropic = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 });
    premier = await demarrer();
  });
  after(async () => {
    await premier.app.close();
    await api.fermer();
  });

  it("liste les dossiers, à instruire", async () => {
    const dossiers = (await (await fetch(`${premier.url}/api/reclamations`)).json()) as { id: string; statut: string }[];
    assert.equal(dossiers.find(({ id }) => id === DOSSIER)?.statut, "a_instruire");
  });

  it("ouvre une session par réclamation, et une seule", async () => {
    const ouverture = await fetch(`${premier.url}/api/reclamations/${DOSSIER}/instruire`, { method: "POST" });
    assert.equal(ouverture.status, 201);
    assert.match(((await ouverture.json()) as { session: string }).session, /^sesn_faux_\d+$/);
    assert.equal((await fetch(`${premier.url}/api/reclamations/${DOSSIER}/instruire`, { method: "POST" })).status, 409);
    await premier.fin(DOSSIER);
    // La mémoire du client et l’objectif, comme au terminal
    const creation = api.requetes.find(({ chemin }) => chemin === "/v1/sessions");
    assert.ok((creation?.corps.resources as { type: string }[]).some(({ type }) => type === "memory_store"));
    const envoi = api.requetes.find(({ methode, chemin }) => methode === "POST" && chemin.endsWith("/events"));
    assert.deepEqual((envoi?.corps.events as { type: string }[]).map(({ type }) => type), ["user.message", "user.define_outcome"]);
    // Le dossier de la session, les fichiers téléversés supprimés à la fin
    assert.ok(api.requetes.some(({ methode, chemin }) => methode === "DELETE" && chemin.startsWith("/v1/files/")));
  });

  it("deux clics en même temps n’ouvrent qu’une session", async () => {
    const avant = api.requetes.filter(({ chemin }) => chemin === "/v1/sessions").length;
    const statuts = await Promise.all(
      [1, 2].map(async () => (await fetch(`${premier.url}/api/reclamations/KS-105006/instruire`, { method: "POST" })).status),
    );
    assert.deepEqual(statuts.sort(), [201, 409]);
    await premier.fin("KS-105006");
    assert.equal(api.requetes.filter(({ chemin }) => chemin === "/v1/sessions").length, avant + 1);
  });

  it("relaie l’enquête en Server-Sent Events, une ligne par événement, avec son id", async () => {
    const recus = await lireSse(`${premier.url}/api/reclamations/${DOSSIER}/flux`, (lus) => lus.filter(({ event }) => event === "ligne").length === 3);
    assert.deepEqual(recus[0], { id: undefined, event: "etat", data: { statut: "terminee" } });
    const lignes = recus.filter(({ event }) => event === "ligne");
    assert.deepEqual(
      lignes.map(({ data }) => (data as { texte: string }).texte.trim()),
      ["[outil : bash · pdftotext -layout facture.pdf - · always_allow → allow]", "La facture confirme l’applique Sillage.", "Décision écrite."],
    );
    for (const { id, data } of lignes) assert.equal(id, (data as { id: string }).id);
  });

  it("à la reconnexion, ne renvoie que les lignes après Last-Event-ID", async () => {
    const toutes = await lireSse(`${premier.url}/api/reclamations/${DOSSIER}/flux`, (lus) => lus.filter(({ event }) => event === "ligne").length === 3);
    const premiere = toutes.find(({ event }) => event === "ligne")?.id ?? "";
    const suite = await lireSse(`${premier.url}/api/reclamations/${DOSSIER}/flux`, (lus) => lus.filter(({ event }) => event === "ligne").length === 2, {
      "Last-Event-ID": premiere,
    });
    assert.deepEqual(
      suite.filter(({ event }) => event === "ligne").map(({ data }) => (data as { texte: string }).texte.trim()),
      ["La facture confirme l’applique Sillage.", "Décision écrite."],
    );
  });

  it("montre la décision et le courrier une fois l’instruction finie", async () => {
    const dossier = (await (await fetch(`${premier.url}/api/reclamations/${DOSSIER}`)).json()) as Record<string, unknown>;
    assert.equal(dossier.statut, "terminee");
    assert.equal(dossier.decision, "Verdict : recevable");
    assert.match(String(dossier.courrier), /nous vous proposons/);
  });

  it("le conseiller valide la décision : la fiche entre dans la mémoire du client, une fois", async () => {
    const validation = await fetch(`${premier.url}/api/reclamations/${DOSSIER}/decision`, { method: "POST" });
    assert.equal(validation.status, 200);
    assert.ok(((await validation.json()) as { valideeLe: string | null }).valideeLe);
    const ecriture = api.requetes.find(({ methode, chemin }) => methode === "POST" && /^\/v1\/memory_stores\/[^/]+\/memories$/.test(chemin));
    assert.deepEqual(ecriture?.corps, { path: `/reclamations/${DOSSIER}.md`, content: FICHE });
    assert.equal((await fetch(`${premier.url}/api/reclamations/${DOSSIER}/decision`, { method: "POST" })).status, 409);
  });

  it("redémarré, le serveur reprend la session depuis son historique, avec les mêmes lignes", async () => {
    const avant = await lireSse(`${premier.url}/api/reclamations/${DOSSIER}/flux`, (lus) => lus.filter(({ event }) => event === "ligne").length === 3);
    const second = await demarrer();
    try {
      // La page se reconnecte aussitôt, avant la fin de la relecture : elle
      // retrouve sa dernière ligne et ne repart pas du début
      const premiere = avant.find(({ event }) => event === "ligne")?.id ?? "";
      const reconnexion = await lireSse(`${second.url}/api/reclamations/${DOSSIER}/flux`, (lus) => lus.filter(({ event }) => event === "ligne").length === 2, {
        "Last-Event-ID": premiere,
      });
      assert.ok(!reconnexion.some(({ event }) => event === "reprise"));
      assert.equal(reconnexion.filter(({ event }) => event === "ligne").length, 2);
      await second.fin(DOSSIER);
      assert.ok(journal.some((ligne) => ligne.startsWith(`${DOSSIER} : session sesn_faux_`) && ligne.includes("reprise")));
      const apres = await lireSse(`${second.url}/api/reclamations/${DOSSIER}/flux`, (lus) => lus.filter(({ event }) => event === "ligne").length === 3);
      const ids = (recus: EvenementSse[]) => recus.filter(({ event }) => event === "ligne").map(({ id }) => id);
      assert.deepEqual(ids(apres), ids(avant));
    } finally {
      await second.app.close();
    }
  });
});

describe("le conseiller valide un remboursement depuis la page", () => {
  const dossierTemporaire = mkdtempSync(join(tmpdir(), "iris-conseiller-remboursement-"));
  const base = join(dossierTemporaire, "iris.sqlite");
  const remboursements = ouvrirRemboursements(base);
  let api: Awaited<ReturnType<typeof demarrerFausseApiAgents>>;
  let conseiller: Awaited<ReturnType<typeof creerConseiller>>;
  let url: string;

  before(async () => {
    api = await demarrerFausseApiAgents({
      sorties: [
        { nom: "decision.md", contenu: "Verdict : recevable\n\nRemboursement proposé : 200,46 €." },
        { nom: "courrier.md", contenu: "Bonjour Élise,\n\nnous vous proposons le remboursement." },
        { nom: "fiche.md", contenu: "# KS-105006" },
      ],
      evenements: [
        { type: "session.status_running" },
        {
          type: "agent.custom_tool_use",
          id: "sevt_remb",
          name: "rembourser",
          input: { articles: ["AL-HAL-01"], frais_de_livraison: true, motif: "Suspension arrivée cabossée" },
          evaluated_permission: "ask",
          evaluation: { type: "always_ask" },
        },
        { type: "session.status_idle", stop_reason: { type: "requires_action", event_ids: ["sevt_remb"] }, stop_details: null },
      ],
      suites: [
        [
          { type: "session.status_running" },
          { type: "agent.message", content: [{ type: "text", text: "Remboursement soumis et validé." }] },
          { type: "session.status_idle", stop_reason: { type: "end_turn" }, stop_details: null },
        ],
      ],
    });
    conseiller = await creerConseiller({
      anthropic: new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 }),
      registre: ouvrirRegistre(base),
      remboursements,
      identifiants: () => ({ agent: "agent_faux", environnement: "env_faux" }),
      sorties: join(dossierTemporaire, "sorties"),
      journal: () => {},
    });
    await conseiller.app.listen({ port: 0, host: "127.0.0.1" });
    url = `http://127.0.0.1:${(conseiller.app.server.address() as AddressInfo).port}`;
  });
  after(async () => {
    await conseiller.app.close();
    await api.fermer();
  });

  it("la carte montre le montant du back-office et la décision ; validé, le remboursement est enregistré une fois", async () => {
    assert.equal((await fetch(`${url}/api/reclamations/KS-105006/instruire`, { method: "POST" })).status, 201);
    const cartes = (recus: EvenementSse[]) =>
      recus.flatMap(({ event, data }) => (event === "accord" ? [data] : event === "accords" ? (data as { cartes: unknown[] }).cartes : [])) as {
        id: string;
        remboursement: string;
        decision: string;
      }[];
    const recus = await lireSse(`${url}/api/reclamations/KS-105006/flux`, (lus) => cartes(lus).length > 0);
    const [carte] = cartes(recus);
    assert.equal(carte?.id, "sevt_remb");
    assert.match(carte?.remboursement ?? "", /^Total à rembourser : 200,46 €$/m);
    assert.match(carte?.decision ?? "", /^Verdict : recevable/);

    const reponse = await fetch(`${url}/api/reclamations/KS-105006/appels/sevt_remb`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accord: true }),
    });
    assert.equal(reponse.status, 202);
    const encore = await fetch(`${url}/api/reclamations/KS-105006/appels/sevt_remb`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accord: true }),
    });
    assert.equal(encore.status, 409);
    await conseiller.fin("KS-105006");

    assert.equal(remboursements.lire("KS-105006")?.montant, 20046);
    const envois = api.requetes
      .filter(({ methode, chemin }) => methode === "POST" && chemin.endsWith("/events"))
      .flatMap(({ corps }) => corps.events as { type: string }[])
      .map(({ type }) => type);
    assert.deepEqual(envois, ["user.message", "user.define_outcome", "user.tool_confirmation", "user.custom_tool_result"]);
    const dossier = (await (await fetch(`${url}/api/reclamations/KS-105006`)).json()) as { remboursement: { montant: number } | null };
    assert.equal(dossier.remboursement?.montant, 20046);
  });
});
