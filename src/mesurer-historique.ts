import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import type { Compaction, MessageTexte } from "./conversations.ts";
import { calculerCout } from "./cout.ts";
import { avecCompaction, BETA_COMPACTION, LIMITE_JETONS, preparerMessages } from "./historique.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { MODELE } from "./repondre.ts";

// Rejoue une longue conversation, tour par tour, et compte les jetons envoyés
// avec tout l’historique, puis avec l’historique limité et compacté par l’API :
//   npm run historique
const { boutique, messages: conversation } = JSON.parse(
  readFileSync("conversations/longue-conversation.json", "utf8"),
) as { boutique: string; messages: MessageTexte[] };
const systeme = construirePromptSysteme(chargerBoutique(boutique));
const anthropic = new Anthropic();

let compaction: Compaction | undefined;
let totalComplet = 0;
let totalLimite = 0;
let coutCompactions = 0;
let dernierComplet = 0;
let dernierLimite = 0;

console.log(`Limite : ${LIMITE_JETONS} jetons en entrée\n`);
console.log("Tour   Historique complet   Historique limité");
for (let i = 0; i < conversation.length; i += 2) {
  const historique = conversation.slice(0, i);
  const question = conversation[i]!.content;

  // Sans limite : tout l’historique, à chaque tour
  const { input_tokens: complet } = await anthropic.messages.countTokens({
    model: MODELE,
    system: systeme,
    messages: [...historique, { role: "user", content: question }],
  });

  // Avec limite : le bloc de compaction et les derniers messages
  const preparation = await preparerMessages({ modele: MODELE, systeme, historique, compaction }, question);
  if (preparation.nouvelleCompaction) {
    compaction = preparation.nouvelleCompaction;
    coutCompactions += preparation.coutCompaction;
  }
  totalComplet += complet;
  totalLimite += preparation.jetons;
  dernierComplet = complet;
  dernierLimite = preparation.jetons;

  const note = preparation.nouvelleCompaction
    ? `   ← ${preparation.nouvelleCompaction.messages} premiers messages compactés`
    : "";
  console.log(
    `${String(i / 2 + 1).padStart(4)}   ${String(complet).padStart(18)}   ${String(preparation.jetons).padStart(17)}${note}`,
  );
}

// Une requête du dernier tour, puis toute la conversation, au prix du modèle d’Iris
const baisse = Math.round((1 - dernierLimite / dernierComplet) * 100);
console.log(`\nAu dernier tour : ${dernierComplet} jetons par requête contre ${dernierLimite} (-${baisse} %)`);
const coutComplet = calculerCout(MODELE, { input_tokens: totalComplet, output_tokens: 0 });
const coutLimite = calculerCout(MODELE, { input_tokens: totalLimite, output_tokens: 0 });
console.log(`Jetons en entrée sur la conversation : ${totalComplet} contre ${totalLimite}`);
console.log(`Coût de l’entrée (${MODELE}) : ${coutComplet.toFixed(4)} $ contre ${coutLimite.toFixed(4)} $`);
console.log(`Coût des compactions (${MODELE}) : ${coutCompactions.toFixed(4)} $`);

// Le bloc a-t-il gardé l’essentiel ? Une question sur le tout premier message
const derniere = "Au fait, vous pouvez me rappeler le numéro de la commande de la suspension ?";
const preparation = await preparerMessages(
  { modele: MODELE, systeme, historique: conversation, compaction },
  derniere,
);
const reponse = await anthropic.beta.messages.create({
  model: MODELE,
  max_tokens: 16000,
  system: systeme,
  messages: avecCompaction(preparation.bloc, preparation.messages),
  output_config: { effort: "low" },
  betas: [BETA_COMPACTION],
});
const texte = reponse.content
  .filter((bloc) => bloc.type === "text")
  .map((bloc) => bloc.text)
  .join("");
// Le bloc tel qu’Iris le reçoit : un résumé lisible, et une signature que l’API vérifie
const bloc = preparation.bloc;
console.log(`\nBloc de compaction envoyé à Iris (signature de ${bloc?.signature?.length ?? 0} caractères) :\n${bloc?.content}`);
console.log(`\nClient : ${derniere}\nIris : ${texte}`);
