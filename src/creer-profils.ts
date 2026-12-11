import { creerClient } from "./client.ts";
import { creerProfils, lireProfils } from "./profils.ts";
import { listerBoutiques } from "./prompt.ts";

// Les profils utilisateur des boutiques (src/profils.ts) :
//   npm run profils             liste les boutiques et leur profil
//   npm run profils -- creer    crée le profil de celles qui n’en ont pas (ou
//                               reprend celui que l’organisation a déjà pour elle)
// Une fois créés, chaque requête faite pour une boutique porte son profil : le
// tri, la réponse, le comptage des jetons et la compaction.

const commande = process.argv[2];
if (commande && commande !== "creer") {
  console.error("Usage : npm run profils [-- creer]");
  process.exit(1);
}

if (commande === "creer") {
  const crees = await creerProfils(creerClient());
  if (crees.length === 0) console.log("Chaque boutique a déjà son profil : rien de créé.");
  for (const { boutique, id, repris } of crees) {
    console.log(`${repris ? "Profil existant repris" : "Profil créé"} pour ${boutique} : ${id}`);
  }
  console.log("");
}

const profils = lireProfils();
for (const boutique of listerBoutiques()) {
  console.log(`${boutique.padEnd(18)} ${profils[boutique] ?? "aucun profil : ses requêtes partent sans profil"}`);
}
