import { parseArgs } from "node:util";
import { boucleAgent } from "./agent.ts";
import { calculerCout } from "./cout.ts";
import { blocsDocuments, avecDocuments } from "./documents.ts";
import { outilsIris } from "./outils-iris.ts";
import { avecConnecteur, connecteurMcp, MCP_KALYO_SHOP_URL } from "./outils-mcp.ts";
import { chargerBoutique, construirePromptSysteme, listerBoutiques } from "./prompt.ts";
import { profilDe } from "./profils.ts";
import { pseudonyme } from "./pseudonyme.ts";
import { MODELE, OUTILS_ANTHROPIC, requeteReponse } from "./repondre.ts";
import { EXECUTION_CODE, RECHERCHE_WEB } from "./outils-anthropic.ts";

// Le préchauffage du cache, avant que les clients arrivent :
//   npm run prechauffer [-- --boutique thes-de-la-brume]
// Le premier client d’une boutique, le matin ou juste après un déploiement,
// attend que l’API lise et écrive dans le cache tout le préfixe commun : outils,
// prompt système et documents de la boutique. Le préchauffage fait cette
// écriture à sa place : une requête avec max_tokens à 0, qui lit le prompt,
// écrit le cache à chaque point de cache, et revient sans rien générer. Le
// point de cache d’une heure est sur le dernier document (src/documents.ts) :
// c’est le dernier bloc commun à toutes les conversations de la boutique.
//
// La requête est celle d’une vraie réponse (requeteReponse) : mêmes outils,
// dans le même ordre, même effort, mêmes bêtas. Un écart, et l’entrée écrite
// ne serait jamais relue. Elle coûte l’écriture du préfixe, au prix d’une
// heure ; sans client dans l’heure, cette écriture est perdue.

const { values } = parseArgs({ options: { boutique: { type: "string" } } });
const boutiques = values.boutique ? [values.boutique] : listerBoutiques();
if (MCP_KALYO_SHOP_URL && !avecConnecteur()) {
  console.error("Le préchauffage suit Iris avec ses propres outils ou le connecteur MCP, pas un serveur MCP local.");
  process.exit(1);
}

let total = 0;
for (const boutique of boutiques) {
  const session = { boutique, client: "prechauffage" };
  const connecteur = avecConnecteur() ? connecteurMcp(session) : undefined;
  const debut = performance.now();
  const { message } = await boucleAgent(
    {
      ...requeteReponse({
        systeme: construirePromptSysteme(chargerBoutique(boutique)),
        // Les documents de la boutique, puis un message qui ne sera pas lu
        // comme une question : l’API exige un message, rien n’y répond
        messages: avecDocuments(blocsDocuments(boutique), [{ role: "user", content: "préchauffage" }]),
        utilisateur: pseudonyme(boutique, "prechauffage"),
        profil: profilDe(boutique),
        connecteur,
        outilsAnthropic: connecteur ? [RECHERCHE_WEB, EXECUTION_CODE] : OUTILS_ANTHROPIC,
        previousMessageId: null,
      }),
      // Rien à générer : l’API lit le prompt, écrit le cache et s’arrête
      max_tokens: 0,
    },
    session,
    { outils: connecteur ? [] : outilsIris(session) },
  );
  const duree = Math.round(performance.now() - debut);
  const { usage } = message;
  const cout = calculerCout(MODELE, usage);
  total += cout;
  console.log(`${boutique} : ${message.stop_reason}, ${duree} ms`);
  console.log(
    `  ${usage.cache_creation_input_tokens ?? 0} jetons écrits dans le cache (dont ${usage.cache_creation?.ephemeral_1h_input_tokens ?? 0} pour une heure), ${usage.cache_read_input_tokens ?? 0} déjà en cache, ${usage.output_tokens} en sortie`,
  );
  console.log(`  ${cout.toFixed(4)} $`);
}
console.log(`\nPréchauffage : ${total.toFixed(4)} $`);
