import { creerClient } from "./client.ts";
import { BETA_MCP } from "./outils-mcp.ts";
import { tableau } from "./organisation.ts";
import { bilan, identifiantsManquants, modeleSur, PLATEFORMES, PLATEFORMES_CONNUES, type Plateforme, tableauDesPertes, USAGES_D_IRIS } from "./plateformes.ts";
import { MODELE_ESSAI, premiereRequete } from "./premiere-requete.ts";

// Iris chez le cloud d’un client :
//   npm run plateformes                 ce qu’Iris garde et perd, plateforme par plateforme
//   npm run plateformes -- bedrock      le détail d’une plateforme, et sa première requête
// La première requête ne part que si les identifiants de la plateforme sont
// dans l’environnement ; sinon le script dit ce qui manque, sans rien appeler.
const demandee = process.argv[2];

if (!demandee) {
  const { entetes, lignes } = tableauDesPertes();
  for (const ligne of tableau(entetes, lignes)) console.log(ligne);
  console.log("");
  for (const plateforme of PLATEFORMES_CONNUES) {
    const { oui, "en partie": enPartie, non, "non documenté": inconnus } = bilan(plateforme);
    console.log(
      `${PLATEFORMES[plateforme].nom} : garde ${oui.length} usages sur ${Object.keys(USAGES_D_IRIS).length}, ${enPartie.length} en partie, en perd ${non.length}${inconnus.length ? `, ${inconnus.length} non documenté` : ""}`,
    );
  }
  // L’en-tête du connecteur MCP d’Iris n’existe pas partout. On ne revient pas
  // à l’ancien sur l’API d’Anthropic : on le changerait sur la plateforme
  console.log(`\nLe connecteur MCP d’Iris envoie l’en-tête ${BETA_MCP} (src/outils-mcp.ts) : Claude Platform on AWS et Foundry ne listent que mcp-client-2025-11-20.`);
  console.log("\nnpm run plateformes -- <plateforme> pour le détail :", PLATEFORMES_CONNUES.join(", "));
} else {
  if (!(PLATEFORMES_CONNUES as readonly string[]).includes(demandee)) {
    console.error(`Plateforme inconnue : ${demandee} (${PLATEFORMES_CONNUES.join(", ")})`);
    process.exit(1);
  }
  const plateforme = demandee as Plateforme;
  const fiche = PLATEFORMES[plateforme];
  console.log(fiche.nom);
  console.log(`  Exploitée par      ${fiche.exploitant}`);
  console.log(`  Facturée par       ${fiche.facturation}`);
  console.log(`  Sous-traitant      ${fiche.sousTraitant}`);
  console.log(`  Client du SDK      ${fiche.classe}, paquet ${fiche.paquet}`);
  console.log(`  Modèle du tri      ${modeleSur(plateforme, MODELE_ESSAI)}`);
  console.log(`  IRIS_PLATEFORME    ${fiche.clientComplet ? `accepté : creerClient rend ce client` : "refusé : le client n’a pas toute la surface qu’attend le code d’Iris"}`);
  console.log("");
  for (const statut of ["en partie", "non", "non documenté"] as const) {
    const usages = bilan(plateforme)[statut];
    if (!usages.length) continue;
    console.log({ "en partie": "En partie", non: "Perdu", "non documenté": "Non documenté" }[statut]);
    for (const usage of usages) {
      const { note } = fiche.usages[usage];
      console.log(`  ${USAGES_D_IRIS[usage].nom} (${USAGES_D_IRIS[usage].ou.join(", ")})${note ? ` : ${note}` : ""}`);
    }
  }
  console.log("");
  const manquants = identifiantsManquants(plateforme);
  if (manquants.length) {
    console.log(`Aucune requête : il manque ${manquants.join(", puis ")}.`);
  } else {
    try {
      const resultat =
        plateforme === "anthropic"
          ? `${(await creerClient({ maxRetries: 0 }, { ...process.env, IRIS_PLATEFORME: "anthropic" }).messages.countTokens({ model: MODELE_ESSAI, messages: [{ role: "user", content: "Bonjour Iris" }] })).input_tokens} jetons comptés par ${MODELE_ESSAI}`
          : await premiereRequete(plateforme);
      console.log(`Première requête acceptée : ${resultat}.`);
    } catch (erreur) {
      console.error(`Première requête refusée : ${(erreur as Error).message}`);
      process.exitCode = 1;
    }
  }
}
