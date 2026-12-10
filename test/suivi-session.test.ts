import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { demarrerFausseApiAgents, type EvenementFaux } from "../src/fausse-api-agents.ts";
import { decrire, type Ligne, REFUS_CONSEILLER, suivreSession } from "../src/suivi-session.ts";

// Le suivi d’une session contre une fausse API : le flux se coupe au milieu
// de l’enquête, la session continue sans lui, et le suivi se reconnecte
const ENQUETE: EvenementFaux[] = [
  { type: "session.status_running" },
  { type: "agent.tool_use", name: "bash", input: { command: "pdftotext -layout facture.pdf -" }, evaluated_permission: "allow", evaluation: { type: "always_allow" } },
  // Le flux se coupe ici : la suite n’est plus que dans l’historique
  { type: "agent.message", content: [{ type: "text", text: "La facture confirme la lampe Atlas." }] },
  { type: "agent.mcp_tool_use", id: "sevt_historique", mcp_server_name: "kalyo-shop", name: "lister_commandes", input: {}, evaluated_permission: "ask", evaluation: { type: "always_ask" } },
  { type: "session.status_idle", stop_reason: { type: "requires_action", event_ids: ["sevt_historique"] }, stop_details: null },
];
const SUITE: EvenementFaux[] = [
  { type: "session.status_running" },
  { type: "agent.message", content: [{ type: "text", text: "Décision écrite." }] },
  { type: "session.status_idle", stop_reason: { type: "end_turn" }, stop_details: null },
];

describe("le suivi d’une session, quand le flux se coupe", () => {
  let api: Awaited<ReturnType<typeof demarrerFausseApiAgents>>;
  let anthropic: Anthropic;
  before(async () => {
    // Le nouveau flux renvoie aussi tout l’historique : le suivi saute ce
    // qu’il a déjà lu
    api = await demarrerFausseApiAgents({ evenements: ENQUETE, suites: [SUITE], coupure: 2, rejouer: true });
    anthropic = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 });
  });
  after(() => api.fermer());

  it("se reconnecte et relit l’historique : aucune ligne perdue, aucune en double, aucun appel tranché deux fois", async () => {
    const session = await anthropic.beta.sessions.create({ agent: "agent_faux", environment_id: "env_faux" });
    const lignes: Ligne[] = [];
    const relectures: number[] = [];
    const { messages } = await suivreSession(anthropic, {
      session: session.id,
      budget: 100,
      surLigne: (ligne) => lignes.push(ligne),
      surReprise: (relus) => relectures.push(relus),
      accorder: async () => false,
      envoyer: () => anthropic.beta.sessions.events.send(session.id, { events: [{ type: "user.message", content: [{ type: "text", text: "Le dossier" }] }] }),
    });
    assert.deepEqual(
      lignes.map(({ genre, texte }) => `${genre} ${texte.trim()}`),
      [
        "outil [outil : bash · pdftotext -layout facture.pdf - · always_allow → allow]",
        "message La facture confirme la lampe Atlas.",
        "outil [outil : lister_commandes (kalyo-shop) · always_ask → ask]",
        "conseiller [conseiller : refusé]",
        "message Décision écrite.",
      ],
    );
    assert.equal(new Set(lignes.map(({ id }) => id)).size, lignes.length);
    assert.deepEqual(messages, ["La facture confirme la lampe Atlas.", "Décision écrite."]);
    // Une reprise : le message, les deux événements de l’enquête et ceux
    // d’avant la coupure
    assert.equal(relectures.length, 1);
    // Deux flux ouverts, un historique lu, une seule réponse au conseiller
    const chemins = api.requetes.map(({ methode, chemin }) => `${methode} ${chemin.replace(session.id, "{id}")}`);
    assert.equal(chemins.filter((chemin) => chemin === "GET /v1/sessions/{id}/events/stream").length, 2);
    assert.equal(chemins.filter((chemin) => chemin === "GET /v1/sessions/{id}/events").length, 1);
    const confirmations = api.requetes
      .filter(({ methode, chemin }) => methode === "POST" && chemin.endsWith("/events"))
      .flatMap(({ corps }) => corps.events as { type: string }[])
      .filter(({ type }) => type === "user.tool_confirmation");
    assert.deepEqual(confirmations, [{ type: "user.tool_confirmation", tool_use_id: "sevt_historique", result: "deny", deny_message: REFUS_CONSEILLER }]);
  });

  it("une reprise relit une session finie sans rien renvoyer, avec les mêmes lignes", async () => {
    const session = (await anthropic.beta.sessions.list()).data.at(-1);
    assert.ok(session);
    const avant = api.requetes.length;
    const lignes: Ligne[] = [];
    await suivreSession(anthropic, { session: session.id, budget: 100, reprise: true, surLigne: (ligne) => lignes.push(ligne) });
    assert.equal(lignes.length, 5);
    assert.equal(lignes[3]?.texte, "[conseiller : refusé]\n");
    assert.ok(!api.requetes.slice(avant).some(({ methode }) => methode === "POST"));
  });
});

describe("ce que dit chaque événement", () => {
  it("garde l’id de l’événement, et ne dit rien des statuts ni de nos envois", () => {
    const message = { id: "sevt_1", type: "agent.message", processed_at: "", content: [{ type: "text", text: "Bonjour" }] } as const;
    assert.deepEqual(decrire(message as never, 100), { id: "sevt_1", genre: "message", texte: "Bonjour\n\n" });
    assert.equal(decrire({ id: "sevt_2", type: "session.status_running", processed_at: "" } as never, 100), undefined);
    assert.equal(decrire({ id: "sevt_3", type: "user.message", processed_at: "", content: [] } as never, 100), undefined);
  });
});

describe("un outil personnalisé, lancé par le suivi", () => {
  const CALCUL: EvenementFaux[] = [
    { type: "session.status_running" },
    {
      type: "agent.custom_tool_use",
      id: "sevt_calcul",
      name: "calculer_remboursement",
      input: { articles: ["AL-HAL-01"], frais_de_livraison: true, motif: "Suspension cabossée" },
      evaluated_permission: "allow",
      evaluation: { type: "always_allow" },
    },
    // Le repos qui liste l’appel arrive même quand on y a déjà répondu
    { type: "session.status_idle", stop_reason: { type: "requires_action", event_ids: ["sevt_calcul"] }, stop_details: null },
  ];
  const FIN: EvenementFaux[] = [
    { type: "session.status_running" },
    { type: "agent.message", content: [{ type: "text", text: "Remboursement proposé : 200,46 €." }] },
    { type: "session.status_idle", stop_reason: { type: "end_turn" }, stop_details: null },
  ];

  // Suit une session neuve, et rend ses lignes, ses appels lancés et ce
  // qu’on a envoyé à l’API
  const suivre = async (scenario: Parameters<typeof demarrerFausseApiAgents>[0]) => {
    const api = await demarrerFausseApiAgents(scenario);
    try {
      const anthropic = new Anthropic({ baseURL: api.url, apiKey: "cle-factice", maxRetries: 0 });
      const session = await anthropic.beta.sessions.create({ agent: "agent_faux", environment_id: "env_faux" });
      const lignes: Ligne[] = [];
      const lances: string[] = [];
      await suivreSession(anthropic, {
        session: session.id,
        budget: 100,
        surLigne: (ligne) => lignes.push(ligne),
        executer: async ({ id }) => (lances.push(id), { contenu: "Total à rembourser : 200,46 €", erreur: false }),
        envoyer: () => anthropic.beta.sessions.events.send(session.id, { events: [{ type: "user.message", content: [{ type: "text", text: "Le dossier" }] }] }),
      });
      const envois = api.requetes
        .filter(({ methode, chemin }) => methode === "POST" && chemin.endsWith("/events"))
        .flatMap(({ corps }) => corps.events as { type: string }[]);
      return { lignes, lances, envois };
    } finally {
      await api.fermer();
    }
  };

  it("se lance dès l’appel, et son résultat part une fois, sans demande d’accord", async () => {
    const { lignes, lances, envois } = await suivre({ evenements: CALCUL, suites: [FIN] });
    assert.deepEqual(lances, ["sevt_calcul"]);
    assert.deepEqual(envois.slice(1), [
      { type: "user.custom_tool_result", custom_tool_use_id: "sevt_calcul", content: [{ type: "text", text: "Total à rembourser : 200,46 €" }], is_error: false },
    ]);
    assert.deepEqual(
      lignes.map(({ texte }) => texte),
      [
        '[outil maison : calculer_remboursement · {"articles":["AL-HAL-01"],"frais_de_livraison":true,"motif":"Suspension cabossée"} · always_allow → allow]\n',
        "[← calculer_remboursement]\n  │ Total à rembourser : 200,46 €\n",
        "Remboursement proposé : 200,46 €.\n\n",
      ],
    );
  });

  it("un appel arrivé pendant une coupure se lance à la reprise, une seule fois", async () => {
    const { lances, envois } = await suivre({ evenements: CALCUL, suites: [FIN], coupure: 1, rejouer: true });
    assert.deepEqual(lances, ["sevt_calcul"]);
    assert.equal(envois.filter(({ type }) => type === "user.custom_tool_result").length, 1);
    assert.ok(!envois.some(({ type }) => type === "user.tool_confirmation"));
  });
});
