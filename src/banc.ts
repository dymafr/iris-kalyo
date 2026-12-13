import { parseArgs } from "node:util";

// Le banc d’essai d’Iris : un seul point d’entrée, une commande par usage.
//   npm run banc -- jeu                la composition du jeu d’essai, sans appel à l’API
//   npm run banc -- conversations      le tri et la suite des conversations, notés
//       [--jeu travail|cache|tout] [--modele-tri <id>] [--prompt-tri <fichier>]
//       [--reponses] [--juge <id>] [--effort-juge <effort>] [--paralleles 4] [--etiquette <nom>] [--repetitions <n>]
//       [--seulement <id>,<id>]          quelques cas, pour un essai
//       [--tri-de <a>,<b>]               le tri de passages déjà faits, repris tel quel
//   Les réglages d’Iris, pour conversations et barriere (src/reglages.ts) :
//       [--reglage economique|qualite] [--modele-tri <id>] [--effort-tri <effort>]
//       [--modele-reponse <id>] [--effort-reponse <effort>]
//   npm run banc -- rejuger <passage>   les réponses gardées d’un passage, jugées de nouveau
//       [--juge <id>] [--effort-juge <effort>] [--repetitions <n>] [--etiquette <nom>]
//   npm run banc -- calibrer [--juge <id>]   le juge contre les étiquettes posées à la main
//   npm run banc -- comparer <a> <b>   deux résultats côte à côte (chemins ou étiquettes)
//   npm run banc -- reclamations       les réclamations du 8 décembre, instruites par Iris Réclamations
//       [--jeu travail|cache|tout] [--version <n>] [--paralleles 4] [--etiquette <nom>]
//       [--seulement KS-…,KS-…]
//   npm run banc -- barriere           la barrière qualité de la CI : tri et suite, contre les planchers
//       [--paralleles 4] [--reglage …]   code de sortie 1 si un plancher n’est pas tenu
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
    reglage: { type: "string" },
    "effort-tri": { type: "string" },
    "modele-reponse": { type: "string" },
    "effort-reponse": { type: "string" },
    reponses: { type: "boolean", default: false },
    juge: { type: "string" },
    "effort-juge": { type: "string" },
    paralleles: { type: "string", default: "4" },
    etiquette: { type: "string" },
    repetitions: { type: "string", default: "1" },
    version: { type: "string" },
    seulement: { type: "string" },
    "tri-de": { type: "string" },
  },
});
const [commande = "aide", ...fichiers] = positionals;

// Les réglages d’Iris se lisent au chargement de ses modules
// (src/reglages.ts) : les options deviennent des variables avant les imports
for (const [option, variable] of [
  ["reglage", "IRIS_REGLAGE"],
  ["modele-tri", "IRIS_MODELE_TRI"],
  ["effort-tri", "IRIS_EFFORT_TRI"],
  ["modele-reponse", "IRIS_MODELE_REPONSE"],
  ["effort-reponse", "IRIS_EFFORT"],
] as const) {
  const valeur = values[option];
  if (valeur !== undefined) process.env[variable] = valeur;
}

const jeu = values.jeu;
if (jeu !== "travail" && jeu !== "cache" && jeu !== "tout") throw new Error(`--jeu : travail, cache ou tout, pas « ${jeu} »`);
const paralleles = Number(values.paralleles);
if (!Number.isInteger(paralleles) || paralleles < 1) throw new Error(`--paralleles : un entier positif, pas « ${values.paralleles} »`);
const repetitions = Number(values.repetitions);
// L’effort du juge : bas, sauf --effort-juge
const effortJuge = async () => {
  const { estUnEffort } = await import("./reglages.ts");
  const effort = values["effort-juge"];
  if (effort === undefined) return undefined;
  if (!estUnEffort(effort)) throw new Error(`--effort-juge : low, medium, high, xhigh ou max, pas « ${effort} »`);
  return effort;
};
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
    const { blocDeLaReponse, cumulDesPassages, evaluerConversations, ligneDuCas, resumeDesConversations } = await import("./banc/conversations.ts");
    const { ecrireResultat } = await import("./banc/resultats.ts");
    const { casInstables } = await import("./banc/comparer.ts");
    const reponses = values.reponses;
    const { lireResultat } = await import("./banc/resultats.ts");
    // Le tri repris d’autres passages (un par jeu, par exemple) : les réponses
    // se comparent sur le même tri
    const triDe = values["tri-de"]
      ?.split(",")
      .map((etiquette) => etiquette.trim())
      .map((etiquette) => ({ etiquette, resultat: lireResultat(etiquette) as Awaited<ReturnType<typeof evaluerConversations>> }));
    const seulement = values.seulement?.split(",").map((id) => id.trim()).filter(Boolean);
    // Les réponses d’Iris consultent le back-office avec ses outils
    const backOffice = reponses ? creerBackOffice({ journal: () => {} }) : undefined;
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
          reponses,
          seulement,
          triDe,
          juge: values.juge,
          effortJuge: await effortJuge(),
          paralleles,
          etiquette: repetitions > 1 ? `${etiquette}-${rang}` : etiquette,
          surAvancement: avancement,
        });
        passages.push(resultat);
        const { configuration } = resultat;
        if (repetitions > 1) console.log(`${rang > 1 ? "\n" : ""}Passage ${rang} sur ${repetitions}`);
        console.log(
          `Jeu : ${configuration.jeu}${configuration.seulement ? " (quelques cas : un essai)" : ""} · tri : ${configuration.modeleTri} en effort ${configuration.effortTri}, ${configuration.promptTri} (${configuration.empreintePromptTri})${configuration.triDe ? `, repris de ${configuration.triDe}` : ""}${configuration.reponses ? ` · réponses : ${configuration.modeleReponse} en effort ${configuration.effortReponse}${configuration.appelProgrammatique ? " (appel programmatique)" : ""}, juge : ${configuration.juge} en effort ${configuration.effortJuge ?? "low"}` : ""}\n`,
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
        console.log(`\n${cumulDesPassages(passages)}`);
      }
    } finally {
      await backOffice?.close();
    }
    break;
  }

  case "rejuger": {
    // Les réponses gardées d’un passage, jugées de nouveau, sans les rédiger
    const [source] = fichiers;
    if (!source) {
      console.error("npm run banc -- rejuger <passage> [--juge <id>] [--effort-juge <effort>] [--repetitions <n>] : un passage avec ses réponses");
      process.exitCode = 1;
      break;
    }
    const { blocDeLaReponse, cumulDesPassages, ligneDuCas, rejugerConversations, resumeDesConversations } = await import("./banc/conversations.ts");
    const { ecrireResultat, lireResultat } = await import("./banc/resultats.ts");
    const { casInstables } = await import("./banc/comparer.ts");
    const resultat = lireResultat(source) as Awaited<ReturnType<typeof rejugerConversations>>;
    const passages = [];
    for (let rang = 1; rang <= repetitions; rang++) {
      const etiquette = values.etiquette ?? `${resultat.etiquette}-rejuge`;
      const rejuge = await rejugerConversations(resultat, {
        juge: values.juge,
        effortJuge: await effortJuge(),
        paralleles,
        etiquette: repetitions > 1 ? `${etiquette}-${rang}` : etiquette,
        surAvancement: avancement,
      });
      passages.push(rejuge);
      const { configuration } = rejuge;
      if (repetitions > 1) console.log(`${rang > 1 ? "\n" : ""}Passage ${rang} sur ${repetitions}`);
      console.log(`Réponses de ${source}, jugées de nouveau · juge : ${configuration.juge} en effort ${configuration.effortJuge}\n`);
      for (const cas of rejuge.cas) console.log(ligneDuCas(cas));
      console.log(`\nL’échantillon des réponses\n\n${rejuge.cas.filter(({ reponse }) => reponse).map(blocDeLaReponse).join("\n\n")}`);
      console.log(`\n${resumeDesConversations(rejuge)}`);
      console.log(`\nRésultat : ${ecrireResultat(rejuge)}`);
    }
    if (repetitions > 1) {
      const instables = casInstables(passages);
      console.log(`\nLe bruit du juge : ${instables.length} réponses sur ${passages[0]?.cas.filter(({ reponse }) => reponse).length ?? 0} changent de verdict d’un jugement à l’autre, sur le même texte`);
      for (const { id, conformes, passages: nombre } of instables) console.log(`  ${id} : conforme ${conformes} fois sur ${nombre}`);
      console.log(`\n${cumulDesPassages(passages)}`);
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
        "  conversations   le tri et la suite de chaque conversation, notés (--reponses : la réponse d’Iris à chacune aussi, jugée)",
        "                  réglages : --reglage economique|qualite, --modele-tri, --effort-tri, --modele-reponse, --effort-reponse",
        "  rejuger <passage>   les réponses gardées d’un passage, jugées de nouveau sans les rédiger (--juge, --effort-juge, --repetitions)",
        "  calibrer        le juge contre les étiquettes de banc/etiquettes.json",
        "  comparer <a> <b>   deux résultats côte à côte, par leur chemin ou leur étiquette",
        "  reclamations    les réclamations du 8 décembre, instruites par Iris Réclamations et notées (--seulement KS-…,KS-… : quelques dossiers)",
        "  barriere        la barrière qualité de la CI : tri et suite du jeu de travail contre les planchers, résumé, code de sortie 1 si un plancher n’est pas tenu",
      ].join("\n"),
    );
    if (commande !== "aide") process.exitCode = 1;
}
