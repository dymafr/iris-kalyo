import Anthropic from "@anthropic-ai/sdk";
import { OUTILS } from "./outils-iris.ts";
import { MODELE } from "./repondre.ts";
import { MODELE_TRI } from "./tri.ts";
import { creerClient } from "./client.ts";

// tool_choice : laisser Claude choisir ses outils, l’obliger à en appeler un, ou
// le lui interdire. La même question, avec les mêmes outils, quatre fois.
//   npm run choix-outil
const question = "Bonjour, ma commande KS-104823 n’est toujours pas arrivée. Elle en est où ?";
const anthropic = creerClient();

async function essayer(titre: string, modele: string, choix: Anthropic.ToolChoice) {
  console.log(`\n${titre} : ${modele}, tool_choice ${JSON.stringify(choix)}`);
  try {
    const message = await anthropic.messages.create({
      model: modele,
      max_tokens: 2048,
      thinking: { type: "adaptive" },
      tools: OUTILS,
      tool_choice: choix,
      messages: [{ role: "user", content: question }],
    });
    console.log(`  stop_reason : ${message.stop_reason}`);
    for (const bloc of message.content) {
      if (bloc.type === "thinking") console.log("  thinking");
      if (bloc.type === "text") console.log(`  text      ${JSON.stringify(bloc.text.slice(0, 160))}… (${bloc.text.length} caractères)`);
      if (bloc.type === "tool_use") console.log(`  tool_use  ${bloc.name} ${JSON.stringify(bloc.input)}`);
    }
  } catch (erreur) {
    // Une requête refusée ne coûte rien : l’API la rejette avant le modèle
    if (!(erreur instanceof Anthropic.BadRequestError)) throw erreur;
    console.log(`  Erreur ${erreur.message}`);
  }
}

// Forcer un outil précis : refusé par Claude Opus 5.5, le modèle d’Iris…
await essayer("1. Forcé", MODELE, { type: "tool", name: "suivre_commande" });
// … accepté par Claude Haiku 5.5, mais l’appel forcé se fait sans réflexion
await essayer("2. Forcé", MODELE_TRI, { type: "tool", name: "suivre_commande" });
// Le choix par défaut : Claude décide, guidé par les descriptions et le prompt
await essayer("3. Au choix", MODELE, { type: "auto" });
// Aucun appel permis. Mais les outils restent décrits dans la requête : Claude
// peut en écrire un appel dans son texte, sans qu’aucun ne soit exécuté
await essayer("4. Interdit", MODELE, { type: "none" });
