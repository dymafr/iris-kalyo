import { createMcpFastifyApp } from "@modelcontextprotocol/fastify";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { Session } from "../src/back-office.ts";
import { lireJeton } from "./jeton.ts";
import { creerServeurMcp } from "./outils.ts";

// Le serveur MCP du back-office, en HTTP (transport Streamable HTTP) : une seule
// adresse, /mcp, qui reçoit chaque message JSON-RPC en POST.

// Ce que lit la requête : le message JSON-RPC, pour le journal
interface Message {
  method?: string;
  params?: { name?: string; arguments?: unknown; protocolVersion?: string };
}

// L’application, sans son écoute : npm run mcp-kalyo-shop la lance (serveur.ts),
// les tests aussi, sur leur propre port. secret : celui qui signe les jetons ;
// journal reçoit une ligne par requête.
export function creerServeurMcpHttp({ secret, journal = (ligne: string) => console.log(ligne) }: { secret: string; journal?: (ligne: string) => void }) {
  // Un serveur MCP neuf à chaque requête, construit pour la session que le
  // jeton a donnée (authInfo, posé plus bas)
  const mcp = createMcpHandler(({ authInfo }) => creerServeurMcp(authInfo!.extra!.session as Session));
  const node = toNodeHandler(mcp);

  // Fastify, protégé contre le DNS rebinding : sur 127.0.0.1, une requête dont
  // l’en-tête Host ou Origin n’est pas local reçoit 403
  const app = createMcpFastifyApp();

  app.all("/mcp", async (requete, reponse) => {
    // Le jeton, dans l’en-tête Authorization : Bearer <jeton>
    const jeton = requete.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
    const session = jeton ? lireJeton(jeton, secret) : null;
    if (!jeton || !session) {
      journal(`${requete.method} /mcp → 401 (jeton ${jeton ? "invalide ou expiré" : "absent"})`);
      return reponse
        .code(401)
        .header("www-authenticate", 'Bearer error="invalid_token"')
        .send({ erreur: "jeton_invalide", message: "Un jeton d’accès valide est requis." });
    }

    // Une ligne par message : qui, la révision du protocole, la méthode, et
    // l’outil appelé avec ses arguments
    const { method, params } = (requete.body ?? {}) as Message;
    const revision = requete.headers["mcp-protocol-version"] ?? params?.protocolVersion ?? "?";
    const appel = params?.name ? ` ${params.name} ${JSON.stringify(params.arguments ?? {})}` : "";
    reponse.raw.on("finish", () =>
      journal(`${session.boutique}/${session.client} ${method ?? requete.method}${appel} (révision ${revision}) → ${reponse.raw.statusCode}`),
    );

    // La réponse est écrite par le gestionnaire MCP, directement sur la
    // connexion : Fastify n’y touche plus. La session suit la requête jusqu’à la
    // fabrique du serveur.
    reponse.hijack();
    const authentifiee = Object.assign(requete.raw, {
      auth: { token: jeton, clientId: session.client, scopes: [], expiresAt: session.exp, extra: { session } },
    });
    await node(authentifiee, reponse.raw, requete.body);
  });

  return app;
}
