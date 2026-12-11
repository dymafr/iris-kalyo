import { parseArgs } from "node:util";

// Le banc d’essai d’Iris : un seul point d’entrée, une commande par usage.
//   npm run banc -- jeu                la composition du jeu d’essai, sans appel à l’API
//   npm run banc -- conversations      le tri et la suite des conversations, notés
//       [--jeu travail|cache|tout] [--modele-tri <id>] [--prompt-tri <fichier>]
//       [--reponses] [--juge <id>] [--paralleles 4] [--etiquette <nom>] [--repetitions <n>]
//   npm run banc -- calibrer [--juge <id>]   le juge contre les étiquettes posées à la main
//   npm run banc -- comparer <a> <b>   deux résultats côte à côte (chemins ou étiquettes)
//   npm run banc -- reclamations       les réclamations du 8 décembre, instruites par Iris Réclamations
//       [--jeu travail|cache|tout] [--version <n>] [--paralleles 4] [--etiquette <nom>]
//       [--seulement KS-…,KS-…]
//   npm run banc -- barriere           la barrière qualité de la CI : tri et suite, contre les planchers
//       [--paralleles 4]                 code de sortie 1 si un plancher n’est pas tenu
//
// Le banc ne touche à rien de ce que servent les vrais clients. Ces variables
// se posent avant tout import du code d’Iris, qui les lit au chargement de
// ses modules : d’où les imports dynamiques plus bas.
// - La base des conversations : une base en mémoire, jamais donnees/iris.sqlite
process.env.IRIS_BASE = ":memory:";
// - Le back-office : celui de démonstration, lancé dans ce processus, à sa
//   date du jour par défaut, sur un port à lui
const PORT_BACK_OFFICE = 3197;
process.env.KALYO_SHOP_URL = `http://127.0.0.1:${PORT_BACK_OFFICE}`;
delete process.env.KALYO_SHOP_AUJOURDHUI;
// - Les outils d’Iris, exécutés par le code, et pas ceux d’un serveur MCP :
//   des résultats reproductibles d’un passage à l’autre
delete process.env.MCP_KALYO_SHOP_URL;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    jeu: { type: "string", default: "travail" },
    "modele-tri": { type: "string" },
    "prompt-tri": { type: "string" },
    reponses: { type: "boolean", default: false },
    juge: { type: "string" },
    paralleles: { type: "string", default: "4" },
    etiquette: { type: "string" },
    repetitions: { type: "string", default: "1" },
    version: { type: "string" },
    seulement: { type: "string" },
  },
});
const [commande = "aide", ...fichiers] = positionals;

const jeu = values.jeu;
if (jeu !== "travail" && jeu !== "cache" && jeu !== "tout") throw new Error(`--jeu : travail, cache ou tout, pas « ${jeu} »`);
const paralleles = Number(values.paralleles);
if (!Number.isInteger(paralleles) || paralleles < 1) throw new Error(`--paralleles : un entier positif, pas « ${values.paralleles} »`);
const repetitions = Number(values.repetitions);
if (!Number.isInteger(repetitions) || repetitions < 1) throw new Error(`--repetitions : un entier positif, pas « ${values.repetitions} »`);

// L’avancement, sur la sortie d’erreur d’un terminal seulement : il ne
// pollue ni un fichier ni les journaux de la CI
const avancement = (faits: number, total: number) => {
  if (process.stderr.isTTY) process.stderr.write(`\r${faits}/${total}${faits === total ? "\n" : ""}`);
};

switch (commande) {
  case "jeu": {
    const { decrireJeu } = await import("./banc/jeu.ts");
    console.log(decrireJeu());
    break;
  }

  case "conversations": {
    const { creerBackOffice } = await import("../kalyo-shop/app.ts");
    const { blocDeLaReponse, evaluerConversations, ligneDuCas, resumeDesConversations } = await import("./banc/conversations.ts");
    const { ecrireResultat } = await import("./banc/resultats.ts");
    const { casInstables } = await import("./banc/comparer.ts");
    // Les réponses d’Iris consultent le back-office avec ses outils
    const backOffice = values.reponses ? creerBackOffice({ journal: () => {} }) : undefined;
    await backOffice?.listen({ host: "127.0.0.1", port: PORT_BACK_OFFICE });
    try {
      // Plusieurs passages avec les mêmes réglages : un résultat chacun,
      // étiqueté -1, -2…, puis les cas qui changent de l’un à l’autre
      const passages = [];
      for (let rang = 1; rang <= repetitions; rang++) {
        const etiquette = values.etiquette ?? `conversations-${jeu}`;
        const resultat = await evaluerConversations({
          jeu,
          modeleTri: values["modele-tri"],
          promptTri: values["prompt-tri"],
          reponses: values.reponses,
          juge: values.juge,
          paralleles,
          etiquette: repetitions > 1 ? `${etiquette}-${rang}` : etiquette,
          surAvancement: avancement,
        });
        passages.push(resultat);
        const { configuration } = resultat;
        if (repetitions > 1) console.log(`${rang > 1 ? "\n" : ""}Passage ${rang} sur ${repetitions}`);
        console.log(
          `Jeu : ${configuration.jeu} · tri : ${configuration.modeleTri}, ${configuration.promptTri} (${configuration.empreintePromptTri})${configuration.reponses ? ` · réponses : ${configuration.modeleReponse}${configuration.appelProgrammatique ? " (appel programmatique)" : ""}, juge : ${configuration.juge}` : ""}\n`,
        );
        for (const cas of resultat.cas) console.log(ligneDuCas(cas));
        const echantillon = resultat.cas.filter(({ reponse }) => reponse);
        if (echantillon.length) console.log(`\nL’échantillon des réponses\n\n${echantillon.map(blocDeLaReponse).join("\n\n")}`);
        console.log(`\n${resumeDesConversations(resultat)}`);
        console.log(`\nRésultat : ${ecrireResultat(resultat)}`);
      }
      if (repetitions > 1) {
        const instables = casInstables(passages);
        console.log(`\nLe bruit : ${instables.length} cas sur ${passages[0]?.cas.length ?? 0} changent d’un passage à l’autre, sans changement de réglage`);
        for (const { id, conformes, passages: nombre } of instables) console.log(`  ${id} : conforme ${conformes} fois sur ${nombre}`);
      }
    } finally {
      await backOffice?.close();
    }
    break;
  }

  case "calibrer": {
    const { calibrerJuge, resumeDuCalibrage } = await import("./banc/calibrer.ts");
    try {
      console.log(resumeDuCalibrage(await calibrerJuge({ juge: values.juge, paralleles })));
    } catch (erreur) {
      console.error(erreur instanceof Error ? erreur.message : erreur);
      process.exitCode = 1;
    }
    break;
  }

  case "reclamations": {
    const version = values.version === undefined ? undefined : Number(values.version);
    if (version !== undefined && (!Number.isInteger(version) || version < 1)) throw new Error(`--version : un entier positif, pas « ${values.version} »`);
    const seulement = values.seulement?.split(",").map((id) => id.trim()).filter(Boolean);
    const { enTeteDesReclamations, EN_TETE_DES_COLONNES, evaluerReclamations, ligneDuDossier, resumeDesReclamations } = await import("./banc/reclamations.ts");
    const { ecrireResultat } = await import("./banc/resultats.ts");
    let resultat: Awaited<ReturnType<typeof evaluerReclamations>>;
    try {
      resultat = await evaluerReclamations({ jeu, version, paralleles, etiquette: values.etiquette, seulement, surAvancement: avancement });
    } catch (erreur) {
      // claude-lock.json absent, un dossier hors du jeu : la raison, sans la pile
      console.error(erreur instanceof Error ? erreur.message : erreur);
      process.exitCode = 1;
      break;
    }
    console.log(`${enTeteDesReclamations(resultat, { epinglee: version !== undefined })}\n`);
    console.log(EN_TETE_DES_COLONNES);
    for (const cas of resultat.cas) console.log(ligneDuDossier(cas));
    console.log(`\n${resumeDesReclamations(resultat)}`);
    console.log(`\nSorties, rapports et journaux : banc/resultats/${resultat.etiquette}/<dossier>/`);
    console.log(`Résultat : ${ecrireResultat(resultat)}`);
    break;
  }

  case "barriere": {
    const { passerLaBarriere } = await import("./banc/barriere.ts");
    process.exitCode = await passerLaBarriere({ jeu, paralleles, surAvancement: avancement });
    break;
  }

  case "comparer": {
    const [a, b] = fichiers;
    if (!a || !b) {
      console.error("npm run banc -- comparer <a> <b> : deux résultats, par leur chemin ou leur étiquette");
      process.exitCode = 1;
      break;
    }
    const { comparer, resumeDeLaComparaison } = await import("./banc/comparer.ts");
    const { lireResultat } = await import("./banc/resultats.ts");
    console.log(resumeDeLaComparaison(comparer(lireResultat(a), lireResultat(b)), { a, b }));
    break;
  }

  default:
    console.log(
      [
        "Le banc d’essai d’Iris : npm run banc -- <commande>",
        "  jeu             la composition du jeu d’essai, sans appel à l’API",
        "  conversations   le tri et la suite de chaque conversation, notés (--reponses : l’échantillon des réponses aussi)",
        "  calibrer        le juge contre les étiquettes de banc/etiquettes.json",
        "  comparer <a> <b>   deux résultats côte à côte, par leur chemin ou leur étiquette",
        "  reclamations    les réclamations du 8 décembre, instruites par Iris Réclamations et notées (--seulement KS-…,KS-… : quelques dossiers)",
        "  barriere        la barrière qualité de la CI : tri et suite du jeu de travail contre les planchers, résumé, code de sortie 1 si un plancher n’est pas tenu",
      ].join("\n"),
    );
    if (commande !== "aide") process.exitCode = 1;
}
