import Anthropic from "@anthropic-ai/sdk";
import { CONSERVATION_SESSIONS_JOURS, effacer, type Genre, type Inventaire, inventaire, JOURNAL, purger } from "./donnees-client.ts";
import { lireIdentifiantsNuit } from "./file-de-nuit.ts";
import { pseudonyme, secretPseudonymes } from "./pseudonyme.ts";
import { creerClient } from "./client.ts";

// Les demandes d’un client sur ses données, depuis le terminal :
//   npm run rgpd -- inventaire atelier-lumen maelle            ce qu’Anthropic et Kalyo gardent de lui
//   npm run rgpd -- effacer atelier-lumen maelle [--confirmer] l’effacer (à blanc sans --confirmer)
//   npm run rgpd -- purger [--confirmer]                       les sessions archivées depuis plus de 90 jours
// Le journal des effacements (donnees/effacements.jsonl) ne garde que le
// pseudonyme du client : IRIS_PSEUDONYMES_SECRET doit être dans .env
const [commande, boutique, client] = process.argv.slice(2).filter((argument) => !argument.startsWith("--"));
const confirmer = process.argv.includes("--confirmer");
secretPseudonymes();
const anthropic = creerClient();

// La file de nuit, si npm run nuit:appliquer l’a créée
let fileDeNuit: string | undefined;
try {
  fileDeNuit = lireIdentifiantsNuit().file;
} catch {
  console.log("Pas de file de nuit dans claude-lock.json : elle n’est pas lue.\n");
}

const NOMS: Record<Genre, string> = { session: "session", fichier: "fichier", coffre: "coffre", store: "store", memoire: "mémoire", local: "local" };
const PLURIELS: Record<Genre, [string, string]> = {
  session: ["session", "sessions"],
  fichier: ["fichier", "fichiers"],
  coffre: ["coffre", "coffres"],
  store: ["store", "stores"],
  memoire: ["mémoire", "mémoires"],
  local: ["élément local", "éléments locaux"],
};
const compte = (nombre: number, [un, plusieurs]: [string, string]) => `${nombre} ${nombre > 1 ? plusieurs : un}`;

function afficher({ client: cible, dossiers, ressources, laisses }: Inventaire) {
  console.log(`${cible.client} chez ${cible.boutique} (pseudonyme ${pseudonyme(cible.boutique, cible.client)})`);
  console.log(`Dossiers : ${dossiers.join(", ") || "aucun"}\n`);
  const chez = (local: boolean) => ressources.filter(({ genre }) => (genre === "local") === local);
  for (const [titre, liste] of [["Chez Anthropic", chez(false)], ["Chez Kalyo", chez(true)]] as const) {
    console.log(`${titre} : ${liste.length ? "" : "rien"}`);
    for (const { genre, id, detail, conservation } of liste) console.log(`  ${NOMS[genre].padEnd(8)} ${id} · ${detail}\n           ${conservation}`);
  }
  if (laisses.length) console.log("\nNon effacé :");
  for (const { id, raison } of laisses) console.log(`  ${id} : ${raison}`);
}

function argumentsClient() {
  if (!boutique || !client) throw new Error(`npm run rgpd -- ${commande} attend une boutique et un client, comme atelier-lumen maelle`);
  return { boutique, client };
}

switch (commande) {
  case "inventaire": {
    afficher(await inventaire(anthropic, argumentsClient(), { fileDeNuit }));
    break;
  }
  case "effacer": {
    const resultat = await effacer(anthropic, argumentsClient(), { fileDeNuit, confirmer });
    afficher(resultat.inventaire);
    if (!confirmer) {
      for (const { id, raison } of resultat.refus) console.log(`\nRefusé : ${id} : ${raison}`);
      console.log("\nÀ blanc : rien n’est supprimé. Relancez avec --confirmer pour effacer ce qui est listé.");
      break;
    }
    const { supprimes, versionsCaviardees, refus } = resultat;
    console.log(`\nEffacé : ${Object.entries(supprimes).map(([genre, nombre]) => compte(nombre, PLURIELS[genre as Genre])).join(", ")} ; ${compte(versionsCaviardees, ["version de mémoire caviardée", "versions de mémoire caviardées"])}`);
    for (const { id, raison } of refus) console.log(`  refusé : ${id} : ${raison}`);
    console.log(`Une ligne au journal ${JOURNAL}, sans donnée personnelle.`);
    break;
  }
  case "purger": {
    const { avant, sessions } = await purger(anthropic, { confirmer });
    console.log(`Sessions archivées avant le ${avant.toLocaleDateString("fr-FR")} (${CONSERVATION_SESSIONS_JOURS} jours) : ${sessions.length}`);
    for (const session of sessions) console.log(`  ${session.id} · ${session.title ?? "sans titre"} · archivée le ${session.archived_at}`);
    console.log(confirmer ? `${sessions.length} sessions supprimées.` : "À blanc : rien n’est supprimé. Relancez avec --confirmer.");
    break;
  }
  default:
    throw new Error(`Commande inconnue : ${commande ?? "aucune"}. Commandes : inventaire, effacer, purger`);
}
