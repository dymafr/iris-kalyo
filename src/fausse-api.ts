import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

// Une fausse API Messages, servie en local : elle répond, dans l’ordre, ce que
// le scénario lui dit. Le SDK y pointe par baseURL, avec une clé factice : la
// vraie clé n’y passe jamais, et rien n’est facturé. De quoi voir ce que fait le
// code quand l’API est surchargée, en panne, lente ou limitée, ou quand Claude
// refuse : des cas qu’on ne provoque pas à la demande sur la vraie API.

// Une réponse de Claude : ses blocs de contenu, sa raison d’arrêt, et son usage
// (des zéros par défaut). Un bloc fallback marque un repli sur un autre modèle ;
// mcp_tool_use et mcp_tool_result, un appel d’outil fait par le connecteur MCP.
export interface MessageFaux {
  content: (
    | { type: "text"; text: string }
    | { type: "tool_use"; id: string; name: string; input: object; caller?: object }
    | { type: "fallback"; from: { model: string }; to: { model: string }; trigger: object }
    | { type: "mcp_tool_use"; id: string; name: string; server_name: string; input: object }
    | { type: "mcp_tool_result"; tool_use_id: string; is_error: boolean; content: { type: "text"; text: string }[] }
  )[];
  stop_reason: "end_turn" | "tool_use" | "max_tokens" | "refusal";
  stop_details?: object;
  usage?: object;
  // Le conteneur de l’exécution de code, quand un programme est suspendu sur
  // un appel d’outil (appel programmatique)
  container?: { id: string; expires_at: string };
}

// Ce que la fausse API répond à une requête : une erreur au format de l’API, ou
// un message (en JSON, ou en flux SSE si la requête le demande). erreurEnCours
// coupe le flux par un événement error, après le début du message.
export interface ReponseFausse {
  erreur?: { statut: number; type: string; message: string; details?: object };
  message?: MessageFaux;
  erreurEnCours?: { type: string; message: string };
  entetes?: Record<string, string>;
  delai?: number; // en ms, avant d’envoyer les en-têtes
}

// Une requête reçue : son corps et ses en-têtes, pour les tests
export interface RequeteRecue {
  corps: { model: string; stream?: boolean; messages: unknown[]; [cle: string]: unknown };
  entetes: IncomingHttpHeaders;
}

// Un scénario : la liste des réponses, la dernière répétée, ou une fonction
export type Scenario = ReponseFausse[] | ((requete: RequeteRecue, numero: number) => ReponseFausse);

export async function demarrerFausseApi(
  scenario: Scenario,
  { port = 0, journal = (ligne: string) => console.log(ligne) } = {},
) {
  const requetes: RequeteRecue[] = [];
  const debut = performance.now();

  const serveur = createServer(async (req, res) => {
    // Une connexion par requête : d’un scénario à l’autre, la fausse API est
    // relancée sur le même port, et une connexion gardée ouverte par le client
    // viserait le serveur déjà fermé
    res.setHeader("connection", "close");
    let texte = "";
    for await (const morceau of req) texte += morceau;
    const requete: RequeteRecue = { corps: JSON.parse(texte || "{}"), entetes: req.headers };
    requetes.push(requete);
    const numero = requetes.length;
    const reponse = typeof scenario === "function" ? scenario(requete, numero) : scenario[Math.min(numero, scenario.length) - 1];
    if (!reponse) throw new Error("Scénario vide");

    // Le SDK numérote ses nouvelles tentatives dans un en-tête
    const tentative = Number(req.headers["x-stainless-retry-count"] ?? 0);
    const quoi = reponse.erreur
      ? `${reponse.erreur.statut} ${reponse.erreur.type}`
      : `200 ${reponse.erreurEnCours ? `flux coupé par ${reponse.erreurEnCours.type}` : `stop_reason ${reponse.message?.stop_reason}`}`;
    const apres = `${((performance.now() - debut) / 1000).toFixed(1).padStart(5)} s`;
    journal(`[fausse API ${apres}] requête ${numero}${tentative ? ` (nouvelle tentative ${tentative})` : ""} → ${quoi}${reponse.delai ? `, après ${reponse.delai} ms` : ""}`);

    if (reponse.delai) await new Promise((fin) => setTimeout(fin, reponse.delai));
    if (res.destroyed) return; // le client a abandonné la requête entre-temps

    const requestId = `req_faux_${numero}`;
    if (reponse.erreur) {
      res.writeHead(reponse.erreur.statut, { "content-type": "application/json", "request-id": requestId, ...reponse.entetes });
      const { type, message, details } = reponse.erreur;
      res.end(JSON.stringify({ type: "error", error: { type, message, ...(details && { details }) }, request_id: requestId }));
      return;
    }

    const { content = [], stop_reason = "end_turn", stop_details = null, usage = {}, container = null } = reponse.message ?? {};
    const message = {
      id: `msg_faux_${numero}`,
      type: "message",
      role: "assistant",
      model: requete.corps.model,
      content,
      stop_reason,
      stop_sequence: null,
      stop_details,
      usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...usage },
      container,
    };
    if (!requete.corps.stream) {
      res.writeHead(200, { "content-type": "application/json", "request-id": requestId, ...reponse.entetes });
      res.end(JSON.stringify(message));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream", "request-id": requestId, ...reponse.entetes });
    const envoyer = (donnees: { type: string; [cle: string]: unknown }) => res.write(`event: ${donnees.type}\ndata: ${JSON.stringify(donnees)}\n\n`);
    envoyer({ type: "message_start", message: { ...message, content: [], stop_reason: null, stop_details: null } });
    if (reponse.erreurEnCours) {
      envoyer({ type: "error", error: reponse.erreurEnCours });
      res.end();
      return;
    }
    for (const [index, bloc] of content.entries()) {
      if (bloc.type === "text") {
        envoyer({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
        envoyer({ type: "content_block_delta", index, delta: { type: "text_delta", text: bloc.text } });
      } else if (bloc.type === "tool_use") {
        envoyer({ type: "content_block_start", index, content_block: { ...bloc, input: {} } });
        envoyer({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(bloc.input) } });
      } else {
        // Un bloc fallback ou du connecteur MCP : son début et sa fin, sans delta
        envoyer({ type: "content_block_start", index, content_block: bloc });
      }
      envoyer({ type: "content_block_stop", index });
    }
    envoyer({
      type: "message_delta",
      delta: { stop_reason: message.stop_reason, stop_sequence: null, stop_details: message.stop_details, container: message.container },
      usage: message.usage,
    });
    envoyer({ type: "message_stop" });
    res.end();
  });

  await new Promise<void>((pret) => serveur.listen(port, "127.0.0.1", pret));
  const url = `http://127.0.0.1:${(serveur.address() as AddressInfo).port}`;
  return {
    url,
    requetes,
    fermer: () => new Promise<void>((fin) => serveur.close(() => fin())),
  };
}
