import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { creerClient } from "./client.ts";
import { calculerCout } from "./cout.ts";
import { mediane } from "./couts.ts";
import { avecDocuments, blocsDocuments } from "./documents.ts";
import { nouveauFil, tourSurLeFil } from "./fil-de-messages.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { profilDe } from "./profils.ts";
import { pseudonyme } from "./pseudonyme.ts";
import { OUTILS } from "./outils-iris.ts";
import { MODELE, OUTILS_ANTHROPIC, requeteReponse } from "./repondre.ts";

// Ce que changent les fils de messages (bêta) pour une conversation d’Iris :
//   npm run fil [-- --sonde] [-- --repetitions 2]
// D’abord la requête d’Iris telle quelle, sur un fil : l’API la refuse, et dit
// pourquoi (--sonde s’arrête là : un refus ne coûte rien). Puis la même conversation de six tours, envoyée deux fois : sans
// fil (toute la conversation à chaque tour, comme Iris) et avec un fil (les
// seuls nouveaux messages). Pour chaque tour : la taille de la requête et le
// temps jusqu’au premier mot. Sans les outils du back-office (ni la lecture de
// page, qui en dépend), pour que chaque tour soit une seule requête ; sans
// nettoyage du contexte, que les fils refusent.

const { values } = parseArgs({ options: { sonde: { type: "boolean", default: false }, repetitions: { type: "string", default: "1" } } });
const repetitions = Number(values.repetitions);
if (!Number.isInteger(repetitions) || repetitions < 1) throw new Error(`--repetitions : un entier positif, pas « ${values.repetitions} »`);

const anthropic = creerClient();
const BOUTIQUE = "atelier-lumen";
const QUESTIONS = [
  "Bonjour, je cherche une lampe de chevet pour une chambre d’enfant. Vous avez des conseils ?",
  "Elle doit rester douce le soir. Quelle lumière me conseillez-vous ?",
  "Et pour la livraison, il faut compter combien de jours en général ?",
  "Si la couleur ne va pas avec la chambre, je peux la renvoyer ?",
  "Les frais de retour sont à ma charge ?",
  "Merci. Vous pouvez me résumer tout ça en deux phrases ?",
];

// La requête d’Iris pour ce client, sans ses messages
const requeteIris = (client: string) =>
  requeteReponse({
    systeme: construirePromptSysteme(chargerBoutique(BOUTIQUE)),
    messages: [],
    utilisateur: pseudonyme(BOUTIQUE, client),
    profil: profilDe(BOUTIQUE),
    connecteur: undefined,
    outilsAnthropic: OUTILS_ANTHROPIC,
    previousMessageId: null,
  });

// 1. La requête d’Iris telle quelle, sur un fil : ses outils (que le chat
// ajoute à ceux d’Anthropic) compris
{
  const { messages: _messages, diagnostics: _diagnostics, ...iris } = requeteIris("fil-essai");
  const requete = { ...iris, tools: [...OUTILS, ...(iris.tools ?? [])] };
  try {
    await tourSurLeFil(anthropic, requete, nouveauFil(), avecDocuments(blocsDocuments(BOUTIQUE), [{ role: "user", content: QUESTIONS[0]! }]));
    console.log("La requête d’Iris passe sur un fil.");
  } catch (erreur) {
    if (!(erreur instanceof Anthropic.APIError)) throw erreur;
    // details.unsupported nomme ce que les fils refusent, quand il est là
    const refuse = (erreur.details as { unsupported?: string[] } | null | undefined)?.unsupported;
    console.log(`La requête d’Iris sur un fil : ${erreur.status} ${erreur.errorCode ?? erreur.type}${refuse ? `, refusé : ${refuse.join(", ")}` : ""}`);
    console.log(`  « ${erreur.apiMessage ?? erreur.message} »`);
  }
}
if (values.sonde) process.exit(0);

// 2. La conversation, sans fil puis avec un fil. Le diagnostic du cache n’a pas
// de sens ici (il compare à la réponse précédente du journal) ; le nettoyage du
// contexte est retiré des deux côtés, pour comparer des requêtes identiques.
interface Tour {
  octets: number;
  premierMot: number;
  cout: number;
}
const tours: Record<"sans fil" | "avec un fil", Tour[]> = { "sans fil": [], "avec un fil": [] };
let total = 0;
for (let rang = 1; rang <= repetitions; rang++) {
  for (const mode of ["sans fil", "avec un fil"] as const) {
    const client = `fil-${mode === "sans fil" ? "sans" : "avec"}-${rang}`;
    const { messages: _messages, diagnostics: _diagnostics, context_management: _nettoyage, ...iris } = requeteIris(client);
    // Sans les outils d’Iris, ni la lecture de page qui n’accepte que les
    // adresses venues de l’un d’eux (suivre_commande)
    const requete = { ...iris, tools: iris.tools?.filter((outil) => !("name" in outil && outil.name === "web_fetch")) };
    const fil = nouveauFil();
    const ligne: string[] = [];
    for (const [i, question] of QUESTIONS.entries()) {
      const nouveaux: Anthropic.Beta.BetaMessageParam[] =
        i === 0 ? avecDocuments(blocsDocuments(BOUTIQUE), [{ role: "user", content: question }]) : [{ role: "user", content: question }];
      // La taille du corps envoyé : toute la conversation sans fil, le seul
      // nouveau message avec un fil (après le premier tour), sans prompt
      // système ni outils. Les bêtas partent dans un en-tête, pas dans le corps.
      const { betas: _betas, ...corps } = requete;
      const { system: _system, tools: _tools, ...fixes } = corps;
      const envoye =
        mode === "sans fil" || i === 0
          ? { ...corps, messages: [...fil.messages, ...nouveaux], ...(mode === "avec un fil" && { thread: { type: "create" } }), stream: true }
          : { ...fixes, messages: nouveaux, thread: { type: "continue", previous_message_id: fil.precedent }, stream: true };
      const octets = Buffer.byteLength(JSON.stringify(envoye));
      const debut = performance.now();
      let premierMot: number | undefined;
      const surTexte = () => void (premierMot ??= performance.now());
      let message: Anthropic.Beta.BetaMessage;
      if (mode === "avec un fil") {
        ({ message } = await tourSurLeFil(anthropic, requete, fil, nouveaux, { surTexte }));
      } else {
        const flux = anthropic.beta.messages.stream({ ...requete, messages: [...fil.messages, ...nouveaux] });
        flux.on("text", surTexte);
        message = await flux.finalMessage();
        fil.messages.push(...nouveaux, { role: "assistant", content: message.content });
      }
      const tour = { octets, premierMot: (premierMot ?? performance.now()) - debut, cout: calculerCout(MODELE, message.usage) };
      total += tour.cout;
      // Le premier tour est le même dans les deux modes : on ne compare que les suivants
      if (i > 0) tours[mode].push(tour);
      ligne.push(`${(tour.premierMot / 1000).toFixed(1)} s (${(octets / 1000).toFixed(1)} ko)`);
    }
    console.log(`${client.padEnd(14)} premier mot par tour : ${ligne.join(" · ")}`);
  }
}

console.log("\nTours 2 à 6, médianes (taille, premier mot) et coût total :");
for (const [mode, liste] of Object.entries(tours)) {
  const cout = liste.reduce((somme, { cout }) => somme + cout, 0);
  console.log(
    `  ${mode.padEnd(12)} requête ${(mediane(liste.map((t) => t.octets)) / 1000).toFixed(1)} ko · premier mot ${(mediane(liste.map((t) => t.premierMot)) / 1000).toFixed(1)} s · ${cout.toFixed(4)} $`,
  );
}
console.log(`Coût : ${total.toFixed(4)} $`);
