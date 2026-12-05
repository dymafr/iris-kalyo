import type Anthropic from "@anthropic-ai/sdk";
import { creerJeton } from "../mcp-kalyo-shop/jeton.ts";
import type { Dossier } from "./reclamations.ts";

// Le jeton qu’Iris Réclamations présente au serveur MCP du back-office : celui
// du chapitre 10 (la boutique et le client, signés avec MCP_KALYO_SHOP_SECRET),
// valable une heure au lieu de cinq minutes. Une instruction dure quelques
// minutes, et le coffre qui le garde est archivé à la fin. Le serveur MCP ne
// change pas : il vérifie la signature et l’heure d’expiration.
export const DUREE_JETON_AGENT = 60 * 60;

// Le jeton du client qui a déposé le dossier, et de lui seul
export function jetonDuDossier(dossier: Dossier, secret: string, maintenant = Date.now()): string {
  return creerJeton({ boutique: dossier.boutique, client: dossier.client }, secret, DUREE_JETON_AGENT, maintenant);
}

// Un coffre par dossier, avec un seul identifiant : le jeton, pour l’adresse du
// serveur MCP. La session reçoit l’ID du coffre ; Anthropic ajoute le jeton aux
// requêtes vers ce serveur. Le jeton ne ressort jamais : l’API ne le rend dans
// aucune réponse.
export async function ouvrirCoffre(client: Anthropic, dossier: Dossier, serveur: string, jeton: string) {
  const coffre = await client.beta.vaults.create({
    display_name: `Réclamation ${dossier.commande}`,
    metadata: { boutique: dossier.boutique, client: dossier.client, commande: dossier.commande },
  });
  const identifiant = await client.beta.vaults.credentials.create(coffre.id, {
    display_name: "Serveur MCP du back-office",
    auth: { type: "static_bearer", mcp_server_url: serveur, token: jeton },
  });
  return { coffre, identifiant };
}

// Archiver le coffre efface ses secrets : une session qui le citerait ensuite
// n’aurait plus de jeton à présenter
export async function fermerCoffre(client: Anthropic, coffre: string) {
  return client.beta.vaults.archive(coffre);
}
