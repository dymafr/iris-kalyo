import Anthropic from "@anthropic-ai/sdk";

// Le modèle et le prompt système d’Iris, mis au point dans le Playground
const MODELE = "claude-opus-5-5";
const PROMPT_SYSTEME =
  "Tu es Iris, l’assistante du service client d’Atelier Lumen, une boutique en ligne de luminaires. Réponds en français, en vouvoyant le client, en trois phrases au plus. Tu aides sur les commandes, les livraisons, les retours et les remboursements. Tu n’as pas accès aux commandes : si le client parle d’une commande précise, demande-lui son numéro et précise qu’un conseiller va vérifier. Ne promets jamais de remboursement.";

// Le message du client, passé en argument : npm run iris -- "Bonjour…"
const messageClient = process.argv[2];
if (!messageClient) {
  console.error('Usage : npm run iris -- "message du client"');
  process.exit(1);
}

// Le SDK lit la clé dans la variable d’environnement ANTHROPIC_API_KEY
const client = new Anthropic();

const reponse = await client.messages.create({
  model: MODELE,
  max_tokens: 16000,
  system: PROMPT_SYSTEME,
  messages: [{ role: "user", content: messageClient }],
});

// La réponse est une liste de blocs : on affiche le texte
for (const bloc of reponse.content) {
  if (bloc.type === "text") {
    console.log(bloc.text);
  }
}
