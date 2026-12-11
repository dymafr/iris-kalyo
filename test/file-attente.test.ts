import assert from "node:assert/strict";
import { test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { classerPanne, FileAttente, FileSaturee, observerLimites } from "../src/file-attente.ts";

// Une horloge que le test avance lui-même
const horloge = () => {
  let t = 0;
  return { maintenant: () => t, avancer: (ms: number) => void (t += ms) };
};
const promesse = () => {
  let finir!: () => void;
  const p = new Promise<void>((resolve) => (finir = resolve));
  return { p, finir };
};

test("au-delà de la limite, les clients attendent et connaissent leur place", async () => {
  const file = new FileAttente({ depart: 2, attenteMax: 5 });
  const travaux = [promesse(), promesse(), promesse(), promesse()];
  const places: number[][] = [[], [], [], []];
  const execs = travaux.map((travail, rang) => file.executer(() => travail.p, (place) => places[rang]?.push(place)));
  assert.equal(file.enCours, 2);
  assert.equal(file.enAttente, 2);
  travaux[0]?.finir();
  await execs[0];
  assert.equal(file.enCours, 2);
  assert.equal(file.enAttente, 1);
  assert.deepEqual(places[2], [1]);
  assert.deepEqual(places[3], [2, 1]);
  for (const travail of travaux) travail.finir();
  await Promise.all(execs);
  assert.equal(file.compteurs.servies, 4);
  assert.equal(file.compteurs.attendues, 2);
});

test("trop de monde devant : FileSaturee, sans attendre", async () => {
  const file = new FileAttente({ depart: 1, attenteMax: 1 });
  const bloque = promesse();
  const premier = file.executer(() => bloque.p);
  const second = file.executer(async () => {});
  await assert.rejects(file.executer(async () => {}), FileSaturee);
  bloque.finir();
  await Promise.all([premier, second]);
});

test("un 429 divise la limite par deux une fois par rafale ; une minute sans 429 la remonte d’un cran", () => {
  const { maintenant, avancer } = horloge();
  const file = new FileAttente({ depart: 8, max: 9, maintenant });
  file.signalerLimite(2);
  assert.equal(file.limite, 4);
  avancer(1000);
  file.signalerLimite(2); // pendant la pause : pas de nouvelle division
  assert.equal(file.limite, 4);
  avancer(3000);
  file.signalerLimite(1);
  assert.equal(file.limite, 2);
  avancer(59_000);
  file.signalerSucces();
  assert.equal(file.limite, 2);
  avancer(1000);
  file.signalerSucces();
  assert.equal(file.limite, 3);
});

test("chaque 429 vu par fetch, nouvelles tentatives comprises, est signalé à la file", async () => {
  const file = new FileAttente({ depart: 4 });
  const faux = (async () => new Response("{}", { status: 429, headers: { "retry-after": "1" } })) as unknown as typeof fetch;
  const reponse = await observerLimites(file, faux)("https://api.example/v1/messages");
  assert.equal(reponse.status, 429);
  assert.equal(file.limite, 2);
  assert.equal(file.compteurs.limites, 1);
});

test("classerPanne distingue les plafonds de dépenses, la rampe, la limite et la surcharge", async () => {
  // L’erreur que construit le SDK pour une vraie réponse de l’API
  const erreurDe = (statut: number, type: string, message: string, code?: string) =>
    new Anthropic({
      apiKey: "essai",
      maxRetries: 0,
      fetch: async () =>
        new Response(JSON.stringify({ type: "error", error: { type, message, ...(code && { details: { error_code: code } }) } }), {
          status: statut,
          headers: { "content-type": "application/json" },
        }),
    }).messages
      .create({ model: "claude-haiku-5-5", max_tokens: 1, messages: [{ role: "user", content: "essai" }] })
      .catch((erreur: unknown) => erreur);
  assert.equal(classerPanne(await erreurDe(429, "rate_limit_error", "", "enforced_spend_limit_reached")), "plafond-depenses");
  assert.equal(classerPanne(await erreurDe(400, "invalid_request_error", "You have reached your specified API usage limits.")), "plafond-depenses");
  assert.equal(classerPanne(await erreurDe(429, "rate_limit_error", "", "ramp_limit_exceeded")), "rampe");
  assert.equal(classerPanne(await erreurDe(429, "rate_limit_error", "")), "limite");
  assert.equal(classerPanne(await erreurDe(529, "overloaded_error", "")), "surcharge");
  assert.equal(classerPanne(await erreurDe(400, "invalid_request_error", "messages: field required")), "autre");
  assert.equal(classerPanne(new Error("autre")), "autre");
});
