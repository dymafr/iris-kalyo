import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import type { MessageTexte, Resume } from "./conversations.ts";
import { calculerCout } from "./cout.ts";
import { LIMITE_JETONS, MODELE_RESUME, preparerMessages } from "./historique.ts";
import { chargerBoutique, construirePromptSysteme } from "./prompt.ts";
import { MODELE, texteDe } from "./repondre.ts";

// Rejoue une longue conversation, tour par tour, et compte les jetons envoyés
// avec tout l’historique, puis avec l’historique limité et résumé :
//   npm run historique
const { boutique, messages: conversation } = JSON.parse(
  readFileSync("conversations/longue-conversation.json", "utf8"),
) as { boutique: string; messages: MessageTexte[] };
const systeme = construirePromptSysteme(chargerBoutique(boutique));
const anthropic = new Anthropic();

let resume: Resume | undefined;
let totalComplet = 0;
let totalLimite = 0;
let coutResumes = 0;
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

  // Avec limite : le résumé et les derniers messages
  const preparation = await preparerMessages({ modele: MODELE, systeme, historique, resume }, question);
  if (preparation.nouveauResume) {
    resume = preparation.nouveauResume;
    coutResumes += preparation.coutResume;
  }
  totalComplet += complet;
  totalLimite += preparation.jetons;
  dernierComplet = complet;
  dernierLimite = preparation.jetons;

  const note = preparation.nouveauResume
    ? `   ← ${preparation.nouveauResume.messages} premiers messages résumés`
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
console.log(`Coût des résumés (${MODELE_RESUME}) : ${coutResumes.toFixed(4)} $`);

// Le résumé a-t-il gardé l’essentiel ? Une question sur le tout premier message
const derniere = "Au fait, vous pouvez me rappeler le numéro de la commande de la suspension ?";
const preparation = await preparerMessages(
  { modele: MODELE, systeme, historique: conversation, resume },
  derniere,
);
const reponse = await anthropic.messages.create({
  model: MODELE,
  max_tokens: 16000,
  system: systeme,
  messages: preparation.messages,
  output_config: { effort: "low" },
});
console.log(`\nRésumé envoyé à Iris :\n${(preparation.nouveauResume ?? resume)?.texte}`);
console.log(`\nClient : ${derniere}\nIris : ${texteDe(reponse)}`);
