import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as attendre } from "node:timers/promises";
import { after, before, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { creerConseiller } from "../conseiller/app.ts";
import { ouvrirRegistre } from "../conseiller/registre.ts";
import { messageDuDossier } from "../src/agent-gere.ts";
import { appelleUneReclamation, lireStatut, ouvrirReclamation, statutPourLeClient } from "../src/escalade.ts";
import { demarrerFausseApiAgents } from "../src/fausse-api-agents.ts";
import { chargerDossier, listerDossiers } from "../src/reclamations.ts";
import { ouvrirRemboursements } from "../src/remboursements.ts";
import { consigneDeSuite, decrireSuite } from "../src/router.ts";
import type { Tri } from "../src/tri.ts";

// Le chat escalade : le message de Jules, dont la lampe Atlas sent le brûlé,
// devient une réclamation, ouverte par le back-office contre une fausse API
// des agents gérés. Les dossiers ouverts vont dans un dossier temporaire
const temporaire = mkdtempSync(join(tmpdir(), "iris-escalade-"));
process.env.RECLAMATIONS_OUVERTES = join(temporaire, "reclamations");
const BASE = join(temporaire, "iris.sqlite");
const MESSAGE = "La lampe reçue hier sent le brûlé dès que je l’allume, et l’interrupteur devient brûlant. Commande KS-105012.";
const TRI = { intention: "produit_abime", numeroCommande: "KS-105012", urgence: "haute", clarification: null, resume: "Lampe Atlas qui sent le brûlé" } satisfies Tri;
const demande = { boutique: "atelier-lumen", client: "jules", question: MESSAGE };

describe("le tri qui appelle une réclamation", () => {
  it("un produit abîmé avec sa commande, et rien d’autre", () => {
    assert.equal(appelleUneReclamation(TRI), true);
    assert.equal(appelleUneReclamation({ ...TRI, numeroCommande: null }), false);
    assert.equal(appelleUneReclamation({ ...TRI, intention: "remboursement" }), false);
  });

  it("Iris donne au client le numéro du dossier, sans annoncer de décision", () => {
    const suite = { type: "reclamation" as const, motif: "urgence haute", dossier: "KS-105012" };
    assert.equal(decrireSuite(suite), "réclamation KS-105012 (urgence haute)");
    assert.match(consigneDeSuite(suite) ?? "", /dossier KS-105012/);
    assert.match(consigneDeSuite(suite) ?? "", /sans annoncer de décision ni de délai/);
  });

  it("le client ne lit qu’un statut, et la décision une fois validée", () => {
    assert.equal(statutPourLeClient({ statut: "a_instruire", valideeLe: null }), "Ouverte, en attente d’instruction");
    assert.equal(statutPourLeClient({ statut: "terminee", valideeLe: null }), "En cours d’instruction");
    assert.equal(statutPourLeClient({ statut: "terminee", valideeLe: "2026-12-04 10:00:00" }), "Décision prise : un conseiller de la boutique vous écrit");
  });
});

describe("le back-office ouvre la réclamation venue du chat", () => {
  let api: Awaited<ReturnType<typeof demarrerFausseApiAgents>>;
  let conseiller: Awaited<ReturnType<typeof creerConseiller>>;
  let adresse: string;

  before(async () => {
    api = await demarrerFausseApiAgents({
      sorties: [{ nom: "decision.md", contenu: "Verdict : recevable" }],
      evenements: [
        { type: "session.status_running" },
        { type: "agent.message", content: [{ type: "text", text: "Décision écrite." }] },
        { type: "session.status_idle", stop_reason: { type: "end_turn" }, stop_details: null },
      ],
    });
    conseiller = await creerConseiller({
      anthropic: new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 }),
      registre: ouvrirRegistre(BASE),
      remboursements: ouvrirRemboursements(BASE),
      identifiants: () => ({ agent: "agent_faux", environnement: "env_faux" }),
      sorties: join(temporaire, "sorties"),
      journal: () => {},
    });
    await conseiller.app.listen({ port: 0, host: "127.0.0.1" });
    adresse = `http://127.0.0.1:${(conseiller.app.server.address() as AddressInfo).port}`;
  });
  after(async () => {
    await conseiller.app.close();
    await api.fermer();
  });

  // La session s’ouvre en arrière-plan : on attend son suivi, puis sa fin
  const finDe = async (id: string) => {
    for (let essai = 0; essai < 100 && !conseiller.fin(id); essai += 1) await attendre(20);
    await conseiller.fin(id);
  };

  it("crée le dossier avec le message, la pièce jointe et la facture, puis ouvre sa session", async () => {
    const piece = { nom: "../interrupteur noirci.jpg", type: "image/jpeg" as const, donnees: Buffer.from("photo").toString("base64") };
    const id = await ouvrirReclamation({ ...demande, piece }, TRI, adresse);
    assert.equal(id, "KS-105012");
    const dossier = chargerDossier("KS-105012");
    assert.equal(dossier.origine, "chat");
    assert.equal(dossier.message, MESSAGE);
    assert.match(dossier.deposeLe, /^2026-12-04T\d\d:\d\d:00\+01:00$/);
    // La pièce garde son seul nom de fichier, rangée avec le dossier
    assert.deepEqual(dossier.pieces, [join(temporaire, "reclamations", "KS-105012", "interrupteur-noirci.jpg"), "conversations/factures/KS-105012.pdf"]);
    assert.equal(readFileSync(dossier.pieces[0] ?? "", "utf8"), "photo");
    await finDe(id);
    // L’en-tête dit d’où vient le dossier
    const [enTete] = messageDuDossier(dossier).content as { text: string }[];
    assert.match(enTete?.text ?? "", /^origine : le chat de la boutique, qui a ouvert la réclamation$/m);
    assert.ok(api.requetes.some(({ chemin }) => chemin === "/v1/sessions"));
  });

  it("une seconde demande sur la même commande retrouve la réclamation ouverte", async () => {
    assert.equal(await ouvrirReclamation(demande, TRI, adresse), "KS-105012");
    assert.deepEqual(
      listerDossiers().filter((id) => id.startsWith("KS-105012")),
      ["KS-105012"],
    );
  });

  it("une commande qui a déjà son dossier, déposé depuis l’espace client, n’en ouvre pas un second", async () => {
    const elise = { boutique: "atelier-lumen", client: "elise", question: "Ma suspension Halo est arrivée cabossée, commande KS-105006." };
    assert.equal(await ouvrirReclamation(elise, { ...TRI, numeroCommande: "KS-105006" }, adresse), "KS-105006");
    assert.ok(!listerDossiers().includes("KS-105006-2"));
  });

  it("la commande d’un autre client, ou un back-office injoignable : pas de réclamation", async () => {
    assert.equal(await ouvrirReclamation({ ...demande, client: "elise" }, TRI, adresse), undefined);
    assert.equal(await ouvrirReclamation(demande, TRI, "http://127.0.0.1:9"), undefined);
    assert.ok(!existsSync(join(temporaire, "reclamations", "KS-105012-2.json")));
  });

  it("le client lit le statut de sa réclamation, et lui seul, sans rien de l’enquête", async () => {
    assert.deepEqual(await lireStatut("atelier-lumen", "jules", "KS-105012", adresse), { id: "KS-105012", statut: "En cours d’instruction" });
    assert.equal(await lireStatut("atelier-lumen", "elise", "KS-105012", adresse), undefined);
    assert.equal(await lireStatut("bivouac-boreal", "jules", "KS-105012", adresse), undefined);
  });
});
