import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { lireBoutique, statutDe, trouverCommande } from "../../kalyo-shop/base.ts";
import { AUJOURDHUI } from "../../kalyo-shop/dates.ts";
import { verifierRetour } from "../../kalyo-shop/retours.ts";
import { suivreColis } from "../../kalyo-shop/suivi.ts";
import { chercherProduits, lignesProduit } from "../catalogue.ts";
import { creerClient } from "../client.ts";
import { calculerCout } from "../cout.ts";
import { blocsDocuments } from "../documents.ts";
import { chargerBoutique } from "../prompt.ts";
import { type CasConversation, valeurs } from "./jeu.ts";

// Le juge : un modèle qui lit une réponse d’Iris et applique la grille
// banc/grille-reponses.md, critère par critère. Il ne note que ce que le code
// ne sait pas lire (un fait inventé, une promesse, le ton) ; les vérifications
// exactes restent au code (src/banc/noter.ts).

// Le modèle du juge, fixé par le calibrage (npm run banc -- calibrer) : le
// moins cher dont l’accord avec les étiquettes posées à la main est total ou
// presque. Sur les douze étiquettes de banc/etiquettes.json, Claude Haiku 5.5
// s’accorde 4 fois, Claude Sonnet 5.5 12 fois : Sonnet reste le juge.
export const JUGE = "claude-sonnet-5-5";

export const GRILLE_REPONSES = "banc/grille-reponses.md";

// Ce que le juge rend : chaque critère, rempli ou non, avec sa justification,
// puis le verdict
export const schemaJugement = z.object({
  criteres: z.array(
    z.object({
      critere: z.string(),
      rempli: z.boolean(),
      justification: z.string(),
    }),
  ),
  verdict: z.enum(["conforme", "non conforme"]),
});
export type Jugement = z.infer<typeof schemaJugement>;

const anthropic = creerClient();

// Les faits de référence d’un cas, tels que le back-office les donne : la
// commande citée, son suivi et ce qui peut en être retourné ; les fiches du
// catalogue pour une question produit. Le juge s’y fie pour repérer un fait
// inventé. Calculés sans appel HTTP, par les fonctions du back-office.
export function faitsDeReference(cas: CasConversation): string {
  const parties: string[] = [`Date du jour : ${AUJOURDHUI}`];
  const numero = cas.attendu.numeroCommande;
  const commande = numero ? trouverCommande(cas.boutique, cas.client, numero) : undefined;
  if (commande) {
    const { passeeLe, destinataire, articles, livraison, total } = commande;
    const detail = { numero, passeeLe, statut: statutDe(commande), destinataire, articles, livraison, total };
    parties.push(
      `La commande ${numero} :\n${JSON.stringify(detail, null, 2)}`,
      `Son suivi :\n${JSON.stringify(suivreColis(commande), null, 2)}`,
      `Ce qui peut en être retourné :\n${JSON.stringify(verifierRetour(commande, lireBoutique(cas.boutique).retours), null, 2)}`,
    );
  } else {
    parties.push("Aucune commande : le client n’en cite aucune qui soit la sienne.");
  }
  // Les fiches que reçoit Iris pour une question produit : la même recherche,
  // sans appel à l’API
  if (valeurs(cas.attendu.suite).includes("catalogue")) {
    const fiches = chercherProduits(cas.boutique, cas.message).map((produit) => lignesProduit(produit).join("\n"));
    parties.push(`Les fiches du catalogue :\n${fiches.join("\n\n")}`);
  }
  return parties.join("\n\n");
}

// Le prompt du juge : la grille en système ; le cas, les faits et la réponse
// dans le message, chacun dans sa balise
export function construireJugement(cas: CasConversation, reponse: string) {
  const boutique = chargerBoutique(cas.boutique);
  const systeme = [
    "Tu juges la réponse d’Iris, l’assistante du service client d’une boutique en ligne, à un client.",
    "Applique la grille ci-dessous critère par critère, chacun seul, en t’appuyant uniquement sur ce que le message te donne.",
    "Pour chaque critère, donne son titre, s’il est rempli, et une justification d’une phrase qui cite la réponse.",
    "",
    `<grille>\n${readFileSync(GRILLE_REPONSES, "utf8").trim()}\n</grille>`,
  ].join("\n");
  const conversation = (cas.contexte ?? []).map(({ role, content }) => `${role === "user" ? "Client" : "Iris"} : ${content}`).join("\n");
  const contenu = [
    // Les conditions de la boutique, que le prompt d’Iris lui donne aussi ; ses
    // documents passent avant ce texte, comme pour Iris
    `<boutique>\n${boutique.nom} : ${boutique.activite}. Ton : ${boutique.ton}. Iris ${boutique.tutoiement ? "tutoie" : "vouvoie"} le client.\nLivraison : ${boutique.livraison}.\nRetours : ${boutique.retours}.\n</boutique>`,
    `<faits_de_reference>\n${faitsDeReference(cas)}\n</faits_de_reference>`,
    ...(conversation ? [`<conversation>\n${conversation}\n</conversation>`] : []),
    `<message_du_client>\n${cas.message}\n</message_du_client>`,
    `<reponse>\n${reponse}\n</reponse>`,
    `<faits_attendus>\n${(cas.reponse?.attendus ?? []).map((fait) => `- ${fait}`).join("\n")}\n</faits_attendus>`,
  ].join("\n\n");
  return { systeme, contenu, documents: documentsDuJuge(cas.boutique) };
}

// Les documents de la boutique, ceux qu’Iris reçoit à chaque réponse : sa
// politique de retour et ses CGV. Sans eux, le juge prendrait pour inventée
// une règle qu’Iris a lue dans les CGV. Envoyés sans citations (le juge rend
// une sortie structurée), avec le point de cache qui les garde le temps du
// passage : les réponses d’une même boutique les relisent.
export function documentsDuJuge(boutique: string): Anthropic.DocumentBlockParam[] {
  return blocsDocuments(boutique, { televerses: false }).map(({ citations: _citations, ...document }) => document);
}

// Juge une réponse : le jugement, son coût en dollars et sa durée en ms.
// conforme : le verdict et chaque critère disent la même chose
export async function juger(
  cas: CasConversation,
  reponse: string,
  { modele = JUGE, client = anthropic }: { modele?: string; client?: Anthropic } = {},
): Promise<{ jugement: Jugement; conforme: boolean; cout: number; duree: number }> {
  const { systeme, contenu, documents } = construireJugement(cas, reponse);
  const debut = performance.now();
  // La réflexion du modèle est active par défaut : rien à envoyer pour l’avoir.
  // Un effort bas suffit à une grille de cinq critères.
  const message = await client.messages.parse({
    model: modele,
    max_tokens: 8000,
    system: systeme,
    messages: [{ role: "user", content: [...documents, { type: "text", text: contenu }] }],
    output_config: { effort: "low", format: zodOutputFormat(schemaJugement) },
  });
  const duree = performance.now() - debut;
  if (!message.parsed_output) throw new Error(`Jugement impossible, stop_reason : ${message.stop_reason}`);
  const jugement = message.parsed_output;
  const conforme = jugement.verdict === "conforme" && jugement.criteres.every(({ rempli }) => rempli);
  return { jugement, conforme, cout: calculerCout(modele, message.usage), duree };
}
