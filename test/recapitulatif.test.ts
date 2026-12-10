import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsSession } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";
import { creerConseiller } from "../conseiller/app.ts";
import { ouvrirRegistre } from "../conseiller/registre.ts";
import { demarrerFausseApiNuit } from "../src/fausse-api-nuit.ts";
import { deposerJournee, dossiersDeLaJournee } from "../src/file-de-nuit.ts";
import {
  type Comptes,
  enregistrer,
  messageEml,
  recapitulatifDeLaNuit,
  nombresInventes,
  preparerRecapitulatif,
  type Recapitulatif,
} from "../src/recapitulatif-du-matin.ts";
import { ouvrirRemboursements } from "../src/remboursements.ts";

// Le récapitulatif du matin : des décisions écrites dans une fausse file de
// nuit pour le 7 et le 8 décembre, et un Claude factice qui rédige
const STORE = "memstore_faux_nuit";
const MOTIFS: Record<string, string> = { "atelier-lumen": "colis abîmé", "bivouac-boreal": "retard de livraison", "thes-de-la-brume": "rétractation" };

// Une décision au format, tirée de la décision attendue du dossier
function decision(attendu: string, boutique: string) {
  const verdict = attendu.startsWith("Non recevable") ? "non recevable" : attendu.startsWith("À compléter") ? "à compléter" : "recevable";
  return [
    `Verdict : ${verdict}`,
    `Motif : ${MOTIFS[boutique]}`,
    "Mesure proposée : selon les CGV",
    "",
    "## Faits établis",
    "## Règles applicables",
    "## À vérifier par le conseiller",
    "",
  ].join("\n");
}

describe("le récapitulatif du matin", () => {
  let api: Awaited<ReturnType<typeof demarrerFausseApiNuit>>;
  let client: Anthropic;
  let recapitulatifs: Recapitulatif[];
  const parBoutique = (slug: string) => recapitulatifs.find(({ boutique }) => boutique === slug) as Recapitulatif;

  before(async () => {
    api = await demarrerFausseApiNuit({
      recapitulatifs: {
        "atelier-lumen": {
          resume: "17 dossiers cette nuit, 16 de plus que la veille : 13 recevables, 3 à compléter, 1 non recevable.",
          tendances: ["Colissimo porte les 17 dossiers, tous pour colis abîmé."],
        },
        "bivouac-boreal": {
          resume: "13 dossiers, dont KS-203531 sans décision. 45 % des colis passent par Mondial Relay.",
          tendances: [],
        },
        "thes-de-la-brume": {
          resume: "10 dossiers, 1 sans décision. Une réclamation de KS-105108 est à revoir.",
          tendances: [],
        },
      },
    });
    client = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 });
    for (const journee of ["2026-12-07", "2026-12-08"]) {
      await deposerJournee(client, STORE, journee);
      for (const { id, attendu, boutique } of dossiersDeLaJournee(journee)) {
        // KS-203531 reste sans décision, KS-301631 a une décision hors format
        if (id === "KS-203531") continue;
        const contenu = id === "KS-301631" ? "Verdict : peut-être\n" : decision(attendu, boutique);
        await client.beta.memoryStores.memories.create(STORE, { path: `/instruites/${journee}/${id}.md`, content: contenu });
      }
    }
    recapitulatifs = await preparerRecapitulatif(client, STORE, "2026-12-08");
  });
  after(() => api.fermer());

  it("les comptes d’une boutique : verdicts, motifs, transporteurs", () => {
    const { dossiers, verdicts, parMotif, parTransporteur, nonCouverts, aValider } = parBoutique("atelier-lumen");
    assert.deepEqual(
      { dossiers, verdicts, parMotif, parTransporteur, nonCouverts },
      {
        dossiers: 17,
        verdicts: { recevable: 13, "à compléter": 3, "non recevable": 1 },
        parMotif: { "colis abîmé": 17 },
        parTransporteur: { Colissimo: 17 },
        nonCouverts: [],
      },
    );
    // Les recevables d’abord, puis les non recevables, puis les dossiers à compléter
    assert.deepEqual(
      aValider.slice(12, 15).map(({ dossier, verdict }) => `${dossier} ${verdict}`),
      ["KS-105156 recevable", "KS-105144 non recevable", "KS-105117 à compléter"],
    );
  });

  it("une décision absente ou hors format laisse le dossier non couvert", () => {
    assert.deepEqual(parBoutique("bivouac-boreal").nonCouverts, ["KS-203531"]);
    assert.deepEqual(parBoutique("bivouac-boreal").parTransporteur, { "Mondial Relay": 12, Colissimo: 1 });
    assert.deepEqual(parBoutique("thes-de-la-brume").nonCouverts, ["KS-301631"]);
  });

  it("l’écart avec la veille, motif par motif et transporteur par transporteur", () => {
    assert.deepEqual(parBoutique("atelier-lumen").ecart, {
      veille: "2026-12-07",
      dossiers: 16,
      parMotif: { "colis abîmé": 16 },
      parTransporteur: { Colissimo: 16 },
    });
    assert.deepEqual(parBoutique("bivouac-boreal").ecart?.parTransporteur, { "Mondial Relay": 11, Colissimo: 1 });
  });

  it("un texte dont chaque nombre est dans les données est gardé", () => {
    const { verifie, resume, tendances } = parBoutique("atelier-lumen");
    assert.equal(verifie, true);
    assert.match(resume, /^17 dossiers cette nuit/);
    assert.equal(tendances.length, 1);
  });

  it("un nombre inventé ou un dossier d’une autre boutique : le texte est écarté", () => {
    const { verifie, resume, tendances, ecarte } = parBoutique("bivouac-boreal");
    assert.deepEqual(
      { verifie, resume, tendances, ecarte },
      { verifie: false, resume: "Le texte rédigé citait un élément absent des données : il est écarté, les chiffres suivent.", tendances: [], ecarte: ["45"] },
    );
    assert.deepEqual(parBoutique("thes-de-la-brume").ecarte, ["KS-105108"]);
  });

  it("nombresInventes : les comptes, les écarts et les dates passent ; un pourcentage calculé, non", () => {
    const donnees = { journee: "2026-12-08", dossiers: 17, ecart: { dossiers: -3 }, decisions: [{ dossier: "KS-105108", mesure: "remboursement de 89,90 €" }] };
    assert.deepEqual(nombresInventes("Le 8 décembre, 17 dossiers, 3 de moins que la veille, contre 0 retard ; KS-105108 : 89,90 €.", donnees, ["KS-105108"]), []);
    assert.deepEqual(nombresInventes("17 dossiers, soit 85 % des colis.", donnees, ["KS-105108"]), ["85"]);
  });

  it("le message à l’équipe : ses seuls dossiers, et des en-têtes en UTF-8", () => {
    for (const recapitulatif of recapitulatifs) {
      const eml = messageEml(recapitulatif, new Date("2026-12-09T05:30:00Z"));
      const [entetes = "", corps = ""] = eml.split("\r\n\r\n");
      const propres = new Set([...recapitulatif.aValider.map(({ dossier }) => dossier), ...recapitulatif.nonCouverts]);
      assert.deepEqual([...new Set(corps.match(/KS-\d{6}/g))].filter((dossier) => !propres.has(dossier)), [], recapitulatif.boutique);
      const sujet = entetes.match(/^Subject: =\?UTF-8\?B\?(.+)\?=$/m)?.[1] ?? "";
      assert.equal(Buffer.from(sujet, "base64").toString("utf8"), `Le récapitulatif du matin : ${recapitulatif.dossiers} réclamations instruites cette nuit`);
      assert.match(entetes, new RegExp(`^To: =\\?UTF-8\\?B\\?.+\\?= <equipe@${recapitulatif.boutique}\\.example>$`, "m"));
      assert.match(entetes, /^Date: Wed, 09 Dec 2026 05:30:00 \+0000$/m);
    }
    const texte = messageEml(parBoutique("atelier-lumen")).split("\r\n\r\n")[1] ?? "";
    assert.match(texte, /^Décisions : 13 recevables, 1 non recevable, 3 à compléter\.$/m);
    assert.match(texte, /^Écart avec la veille : \+16 dossiers \(colis abîmé \+16\)\.$/m);
    assert.match(texte, /^- KS-105144 · non recevable · colis abîmé · selon les CGV$/m);
  });

  it("enregistré, il s’affiche dans le back-office ; un message par boutique est déposé", async () => {
    const dossier = mkdtempSync(join(tmpdir(), "iris-recapitulatif-"));
    const { fichier, envois } = enregistrer(recapitulatifs, "2026-12-08", dossier);
    assert.equal(fichier, join(dossier, "recapitulatifs", "2026-12-08.json"));
    assert.deepEqual(readdirSync(join(dossier, "envois")).sort(), ["2026-12-08-atelier-lumen.eml", "2026-12-08-bivouac-boreal.eml", "2026-12-08-thes-de-la-brume.eml"]);
    assert.equal(envois.length, 3);
    const { app } = await creerConseiller({
      anthropic: client,
      registre: ouvrirRegistre(join(dossier, "iris.sqlite")),
      remboursements: ouvrirRemboursements(join(dossier, "iris.sqlite")),
      identifiants: () => ({ agent: "agent_faux", environnement: "env_faux" }),
      recapitulatifs: join(dossier, "recapitulatifs"),
      journal: () => {},
    });
    const reponse = await app.inject({ method: "GET", url: "/api/recapitulatif" });
    const { journee, boutiques } = reponse.json() as { journee: string; boutiques: Comptes[] };
    assert.equal(journee, "2026-12-08");
    assert.deepEqual(boutiques.map(({ boutique, dossiers }) => `${boutique} ${dossiers}`), ["atelier-lumen 17", "bivouac-boreal 13", "thes-de-la-brume 10"]);
    assert.ok(readFileSync(join(dossier, "envois", "2026-12-08-bivouac-boreal.eml"), "utf8").includes("Sans décision : KS-203531."));
    await app.close();
  });

  it("à la fin d’une nuit, le récapitulatif porte sur la dernière journée déposée, quel que soit le jour de la nuit", async () => {
    const dossier = mkdtempSync(join(tmpdir(), "iris-recapitulatif-"));
    const session = { id: "sesn_nuit", created_at: "2026-12-12T03:00:04Z", resources: [{ type: "memory_store", memory_store_id: STORE }] } as BetaManagedAgentsSession;
    const { journee, envois } = await recapitulatifDeLaNuit(client, session, dossier);
    assert.deepEqual({ journee, envois: envois.length }, { journee: "2026-12-08", envois: 3 });
    await assert.rejects(recapitulatifDeLaNuit(client, { ...session, resources: [] }, dossier), /n’a pas de file de nuit/);
  });

  it("une file vide, ou une journée sans dossier : rien n’est écrit", async () => {
    const dossier = mkdtempSync(join(tmpdir(), "iris-recapitulatif-"));
    const vide = await demarrerFausseApiNuit();
    const session = { id: "sesn_vide", created_at: "2026-12-12T03:00:04Z", resources: [{ type: "memory_store", memory_store_id: STORE }] } as BetaManagedAgentsSession;
    const surFileVide = new Anthropic({ baseURL: vide.url, apiKey: "cle-factice", maxRetries: 0 });
    assert.deepEqual(await recapitulatifDeLaNuit(surFileVide, session, dossier), { journee: null, fichier: null, envois: [] });
    await vide.fermer();
    assert.deepEqual(enregistrer([], "2026-12-10", dossier), { fichier: null, envois: [] });
    assert.deepEqual(readdirSync(dossier), []);
  });
});
