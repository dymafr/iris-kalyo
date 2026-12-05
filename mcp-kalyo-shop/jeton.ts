import { createHmac, timingSafeEqual } from "node:crypto";
import type { Session } from "../src/back-office.ts";

// Le jeton d’accès au serveur MCP. Il porte la session (la boutique et le
// client) et son heure d’expiration, signées avec un secret que seuls
// l’application qui appelle (le serveur d’Iris) et le serveur MCP connaissent.
// Le serveur MCP ne croit que le jeton : aucun argument d’outil ne désigne la
// boutique ni le client, et un jeton modifié n’a plus de signature valide.

// La durée de vie d’un jeton, en secondes : le temps d’une réponse d’Iris
export const DUREE_JETON = 5 * 60;

// La signature HMAC-SHA256 d’un texte, en base64url
function signer(texte: string, secret: string): string {
  return createHmac("sha256", secret).update(texte).digest("base64url");
}

// Le jeton : son contenu, en JSON encodé en base64url, un point, puis la
// signature de ce contenu
export function creerJeton(session: Session, secret: string, duree = DUREE_JETON, maintenant = Date.now()): string {
  const { boutique, client } = session;
  const exp = Math.floor(maintenant / 1000) + duree;
  const contenu = Buffer.from(JSON.stringify({ boutique, client, exp })).toString("base64url");
  return `${contenu}.${signer(contenu, secret)}`;
}

// La session d’un jeton bien signé et pas encore expiré ; null sinon
export function lireJeton(jeton: string, secret: string, maintenant = Date.now()): (Session & { exp: number }) | null {
  const [contenu, signature, ...reste] = jeton.split(".");
  if (!contenu || !signature || reste.length > 0) return null;
  // Comparée à temps constant : la durée de la comparaison ne dit rien de la
  // bonne signature
  const attendue = Buffer.from(signer(contenu, secret));
  const recue = Buffer.from(signature);
  if (recue.length !== attendue.length || !timingSafeEqual(recue, attendue)) return null;
  // Signé par ce secret : le contenu vient bien de l’application
  const session = JSON.parse(Buffer.from(contenu, "base64url").toString("utf8")) as Session & { exp: number };
  return session.exp * 1000 > maintenant ? session : null;
}
