import { parseArgs } from "node:util";
import { lireConversation } from "./conversations.ts";
import { calculerCout } from "./cout.ts";
import { raisonDe } from "./diagnostic-cache.ts";
import { LIMITE_JETONS } from "./historique.ts";
import { decrireEntree, decrireResultat } from "./outils-anthropic.ts";
import { decrireBranchement } from "./outils-mcp.ts";
import { lirePiece } from "./pieces.ts";
import { chargerBoutique } from "./boutiques.ts";
import { secretPseudonymes } from "./pseudonyme.ts";
import { MESSAGE_REFUS, MODELE, repondreEnDirect } from "./repondre.ts";
import { comprendre, decrireSuite } from "./router.ts";
import type { Source } from "./sources.ts";
import { MODELE_TRI } from "./tri.ts";

// Un message envoyé dans le chat d’une boutique, comme depuis son site :
//   npm run chat -- [--boutique atelier-lumen] --client lea [--piece facture.pdf] "Bonjour…"
// Sans message, affiche la conversation enregistrée de ce client. Les outils
// d’Iris appellent le back-office : npm run kalyo-shop, dans un autre terminal.
// Avec MCP_KALYO_SHOP_URL, ils passent par le serveur MCP du back-office
// (npm run mcp-kalyo-shop, src/outils-mcp.ts).
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    boutique: { type: "string", default: "atelier-lumen" },
    client: { type: "string" },
    piece: { type: "string" },
  },
});
const { boutique, client: idClient } = values;
const question = positionals[0];
// La longueur permise est celle de la boutique, comme sur son site
const { longueurMessage } = chargerBoutique(boutique).plafonds;
if (question && question.length > longueurMessage) {
  console.error(`Message trop long : ${question.length} caractères, ${longueurMessage} au plus`);
  process.exit(1);
}
if (!idClient) {
  console.error('Usage : npm run chat -- [--boutique atelier-lumen] --client lea [--piece facture.pdf] ["message du client"]');
  process.exit(1);
}
// Un message part chez Anthropic avec le pseudonyme du client : sans secret,
// on s’arrête avant
if (question) {
  try {
    secretPseudonymes();
  } catch (erreur) {
    console.error((erreur as Error).message);
    process.exit(1);
  }
}

// L’historique de ce client dans cette boutique, lu dans la base
const historique = lireConversation(boutique, idClient);
if (!question) {
  if (historique.length === 0) console.log("Aucune conversation enregistrée.");
  for (const message of historique) {
    console.log(`${message.role === "user" ? "Client" : "Iris"} : ${message.content}`);
  }
  process.exit(0);
}
console.log(`Historique : ${historique.length} message(s) enregistré(s)\n`);

// La pièce jointe, comme si le client l’avait déposée dans le chat
const piece = values.piece ? lirePiece(values.piece) : undefined;
if (piece) console.log(`Pièce jointe : ${piece.nom}\n`);

const demande = { boutique, client: idClient, question, piece };
const debut = performance.now();

// Avant de répondre, Iris comprend la demande et décide de la suite
const compris = await comprendre(demande);
const { tri, suite } = compris;
console.log(
  `Tri : ${tri.intention}, urgence ${tri.urgence}, commande ${tri.numeroCommande ?? "aucune"}`,
);
console.log(`Suite : ${decrireSuite(suite)}\n`);

// La réponse s’affiche au fil de l’eau, morceau par morceau, et chaque passage
// cité est suivi du numéro de ses sources
let premierMot = 0;
const sources = new Map<number, Source>();
process.stdout.write("Iris : ");
const { message, tours, preparation, produits } = await repondreEnDirect(demande, suite, {
  surTexte: (texte) => {
    premierMot ||= performance.now() - debut;
    process.stdout.write(texte);
  },
  surSources: (cites) => {
    process.stdout.write(` [${cites.map((source) => source.numero).join(", ")}]`);
    for (const source of cites) sources.set(source.numero, source);
  },
});
const fin = performance.now() - debut;

if (produits.length > 0) {
  console.log(`\n\nFiches du catalogue jointes : ${produits.map((produit) => produit.ref).join(", ")}`);
}
if (sources.size > 0) console.log("\n\nSources :");
for (const { numero, document, page, adresse, extrait } of sources.values()) {
  const ou = page ? `, page ${page}` : adresse ? ` (${adresse})` : "";
  console.log(`  [${numero}] ${document}${ou} : « ${extrait.replace(/\s+/g, " ")} »`);
}

// Les outils appelés : par le code (tool_use), avec le client MCP du SDK ou non,
// ou par l’API sur le serveur MCP (mcp_tool_use), avec leur résultat
// (mcp_tool_result) dans la même réponse
const blocs = tours.flatMap((tour) => tour.content);
const appels = blocs.filter((bloc) => bloc.type === "tool_use" || bloc.type === "mcp_tool_use");
if (appels.length > 0) console.log(`\n\nOutils appelés (${decrireBranchement()}) :`);
for (const appel of appels) {
  // Un appel venu d’un programme Python (appel programmatique) : son caller
  // désigne l’exécution de code qui l’a lancé
  const programme = appel.type === "tool_use" && appel.caller && "tool_id" in appel.caller ? appel.caller.tool_id : undefined;
  console.log(`  ${appel.name} ${JSON.stringify(appel.input)}${programme ? `, appelé par le programme ${programme}` : ""}`);
  if (appel.type !== "mcp_tool_use") continue;
  const resultat = blocs.find((bloc) => bloc.type === "mcp_tool_result" && bloc.tool_use_id === appel.id);
  if (resultat?.type === "mcp_tool_result") {
    const texte = typeof resultat.content === "string" ? resultat.content : resultat.content.map((bloc) => bloc.text).join("\n");
    console.log(`    → serveur ${appel.server_name}, is_error : ${resultat.is_error}, ${texte.split("\n").length} lignes : ${texte.split("\n")[0]}`);
  }
}

// Les outils d’Anthropic, exécutés par l’API : chaque appel (server_tool_use),
// puis son résultat, dans la même réponse. Les recherches lancées par un
// programme Python (leur caller désigne ce programme) s’affichent sous lui.
const appelsServeur = blocs.filter((bloc) => bloc.type === "server_tool_use");
const lancePar = (appel: (typeof appelsServeur)[number]) =>
  appel.caller && "tool_id" in appel.caller ? appel.caller.tool_id : undefined;
const afficher = (appel: (typeof appelsServeur)[number], retrait: string) => {
  const resultat = blocs.find((bloc) => "tool_use_id" in bloc && bloc.tool_use_id === appel.id);
  const [premiere, ...suite] = decrireEntree(appel);
  console.log(`${retrait}${appel.name} ${premiere}`);
  for (const ligne of suite) console.log(`${retrait}  ${ligne}`);
  for (const lance of appelsServeur.filter((autre) => lancePar(autre) === appel.id)) afficher(lance, `${retrait}    `);
  for (const ligne of decrireResultat(resultat)) console.log(`${retrait}  → ${ligne}`);
};
if (appelsServeur.length > 0) console.log("\n\nOutils d’Anthropic :");
for (const appel of appelsServeur.filter((appel) => !lancePar(appel))) afficher(appel, "  ");
// Le code a tourné dans un conteneur, créé pour cette réponse. D’un tour à
// l’autre, le Tool Runner renvoie lui-même son identifiant (paramètre
// container) ; une nouvelle réponse part d’un conteneur neuf.
const conteneur = tours.find((tour) => tour.container)?.container;
if (conteneur) console.log(`  Conteneur d’exécution créé pour cette réponse (expires_at : ${conteneur.expires_at})`);

console.log(`\n\nstop_reason : ${message.stop_reason}, après ${tours.length} tour(s) de la boucle`);
// Un refus : le texte déjà affiché est à jeter, et l’échange n’est pas enregistré
if (message.stop_reason === "refusal") {
  // La catégorie seule : stop_details porte un fallback_credit_token, un crédit de l’organisation
  console.log(`Réponse refusée, catégorie ${message.stop_details?.category ?? "non précisée"}`);
  console.log(`Le client lit à la place : « ${MESSAGE_REFUS} »`);
}
// Après un repli, un autre modèle a répondu
if (message.model !== MODELE) console.log(`Réponse servie par ${message.model}, après un repli`);
console.log(
  `Prompt et conversation, comptés avant l’envoi : ${preparation.jetons} jetons (limite : ${LIMITE_JETONS})`,
);
// Avec le cache, input_tokens ne compte plus que les jetons lus hors du cache.
// Chaque tour est une requête, qui renvoie toute la conversation.
// Un nettoyage du contexte, s’il s’est déclenché, dit ce qu’il a retiré de la
// requête de ce tour
for (const [i, { usage, context_management }] of tours.entries()) {
  console.log(
    `Jetons en entrée, tour ${i + 1} : ${usage.input_tokens} hors cache, ${usage.cache_creation_input_tokens ?? 0} écrits dans le cache, ${usage.cache_read_input_tokens ?? 0} lus dans le cache`,
  );
  for (const nettoyage of context_management?.applied_edits ?? []) {
    if (nettoyage.type === "clear_tool_uses_20250919") {
      console.log(`  Nettoyage du contexte : ${nettoyage.cleared_tool_uses} résultat(s) d’outils retiré(s), ${nettoyage.cleared_input_tokens} jetons`);
    }
  }
}
// Le diagnostic du cache du premier tour : où cette requête diffère de celle
// de la réponse précédente de la conversation (src/diagnostic-cache.ts)
if (tours[0]) {
  const { raison, manques, enAttente } = raisonDe(tours[0]);
  console.log(
    raison
      ? `Diagnostic du cache : ${raison}${manques ? `, ${manques} jetons que le cache aurait pu fournir` : ""}`
      : enAttente
        ? "Diagnostic du cache : comparaison pas encore finie"
        : "Diagnostic du cache : aucune différence (ou première réponse de la conversation)",
  );
}
// Les recherches web sont facturées à part, en plus des jetons de leurs résultats
const recherches = tours.reduce((total, tour) => total + (tour.usage.server_tool_use?.web_search_requests ?? 0), 0);
if (recherches > 0) console.log(`Recherches web : ${recherches}, à 0,01 $ chacune (comprises dans le coût)`);
// La compaction : le bloc signé qui remplace les plus anciens messages, et ce
// qu’a coûté la requête qui l’a écrit
if (preparation.nouvelleCompaction) {
  console.log(
    `Conversation compactée par l’API (${MODELE}) : ${preparation.nouvelleCompaction.messages} messages remplacés par un bloc signé (${preparation.coutCompaction.toFixed(6)} $)`,
  );
  console.log(`  Résumé du bloc : ${preparation.bloc?.content}`);
} else if (preparation.bloc) {
  console.log("Conversation ouverte par le bloc de compaction déjà enregistré");
}

// Le temps et le coût de chaque modèle : le tri, puis la réponse
const coutTri = calculerCout(MODELE_TRI, compris.reponse.usage);
const coutReponse =
  tours.reduce((cout, tour) => cout + calculerCout(MODELE, tour.usage), 0) + preparation.coutCompaction;
console.log(`\nTri (${MODELE_TRI}) : ${Math.round(compris.duree)} ms, ${coutTri.toFixed(6)} $`);
console.log(
  `Réponse (${MODELE}) : premier mot après ${Math.round(premierMot)} ms, fin après ${Math.round(fin)} ms (tri compris), ${coutReponse.toFixed(6)} $${preparation.coutCompaction ? " (compaction comprise)" : ""}`,
);
