import { calculerCout } from "./cout.ts";
import { MODELE, repondreEnDirect } from "./repondre.ts";

// Ce que le cache écrit, puis relit, par le vrai chemin d’Iris : deux messages
// d’un même client, puis le premier message d’un autre client de la boutique.
//   npm run cache
// Chaque passage crée deux clients neufs dans la base (mesure-cache-…).
const boutique = "atelier-lumen";
const passage = Date.now();
const messages = [
  { client: `mesure-cache-${passage}-a`, question: "Bonjour, vous livrez en Belgique ?" },
  { client: `mesure-cache-${passage}-a`, question: "Et si la lampe ne me plaît pas, je peux la renvoyer depuis la Belgique ?" },
  { client: `mesure-cache-${passage}-b`, question: "Bonjour, je peux payer en plusieurs fois ?" },
];

for (const [i, { client, question }] of messages.entries()) {
  const debut = performance.now();
  let premierMot = 0;
  const { message } = await repondreEnDirect({ boutique, client, question }, { type: "reponse" }, {
    surTexte: () => {
      premierMot ||= performance.now() - debut;
    },
  });
  const usage = message.usage;
  const ecrits = usage.cache_creation_input_tokens ?? 0;
  const relus = usage.cache_read_input_tokens ?? 0;
  // Le même message sans cache : tous les jetons au prix normal de l’entrée
  const sansCache = calculerCout(MODELE, {
    input_tokens: usage.input_tokens + ecrits + relus,
    output_tokens: usage.output_tokens,
  });

  console.log(`\nMessage ${i + 1}, client ${client.at(-1)} : « ${question} »`);
  console.log(`  input_tokens                 ${String(usage.input_tokens).padStart(6)}   lus hors du cache`);
  console.log(
    `  cache_creation_input_tokens  ${String(ecrits).padStart(6)}   écrits : ${usage.cache_creation?.ephemeral_1h_input_tokens ?? 0} pour 1 heure, ${usage.cache_creation?.ephemeral_5m_input_tokens ?? 0} pour 5 minutes`,
  );
  console.log(`  cache_read_input_tokens      ${String(relus).padStart(6)}   relus dans le cache`);
  console.log(`  output_tokens                ${String(usage.output_tokens).padStart(6)}`);
  console.log(
    `  Coût : ${calculerCout(MODELE, usage).toFixed(6)} $ (sans cache : ${sansCache.toFixed(6)} $), premier mot après ${Math.round(premierMot)} ms`,
  );
}
