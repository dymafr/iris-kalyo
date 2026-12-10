import { createHmac } from "node:crypto";

// Le pseudonyme d’un client : une empreinte HMAC-SHA-256 de la boutique et du
// client, avec un secret qui ne quitte pas le serveur. Il est stable (le même
// client a toujours le même), opaque (rien ne permet d’en retrouver le nom
// sans le secret) et propre à Kalyo (un autre secret donne d’autres
// pseudonymes). Il part dans metadata.user_id des requêtes à l’API Messages
// qui servent un client : la documentation y demande un identifiant opaque,
// sans nom, e-mail ni téléphone. Il signe aussi le journal des effacements.

const VARIABLE = "IRIS_PSEUDONYMES_SECRET";

// Le secret, lu dans .env : sans lui, pas de pseudonyme, et les commandes qui
// en ont besoin refusent de démarrer
export function secretPseudonymes(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env[VARIABLE]?.trim();
  if (!secret) {
    throw new Error(
      `${VARIABLE} manque dans .env : il pseudonymise les clients envoyés à Anthropic. Une longue chaîne aléatoire, par exemple : openssl rand -base64 32`,
    );
  }
  return secret;
}

// 32 caractères hexadécimaux (128 bits) suffisent à distinguer les clients ;
// l’API accepte 512 caractères au plus
export function pseudonyme(boutique: string, client: string, secret = secretPseudonymes()): string {
  const empreinte = createHmac("sha256", secret).update(`${boutique}\n${client}`, "utf8").digest("hex");
  return `cli_${empreinte.slice(0, 32)}`;
}
