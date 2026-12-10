import { parseArgs } from "node:util";

// Le banc d’essai d’Iris : un seul point d’entrée, une commande par usage.
//   npm run banc -- jeu                la composition du jeu d’essai, sans appel à l’API
//   npm run banc -- conversations      le tri et la suite des conversations, notés
//       [--jeu travail|cache|tout] [--modele-tri <id>] [--prompt-tri <fichier>]
//       [--reponses] [--juge <id>] [--paralleles 4] [--etiquette <nom>]
//   npm run banc -- calibrer [--juge <id>]   le juge contre les étiquettes posées à la main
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
  },
});
const [commande = "aide"] = positionals;

const jeu = values.jeu;
if (jeu !== "travail" && jeu !== "cache" && jeu !== "tout") throw new Error(`--jeu : travail, cache ou tout, pas « ${jeu} »`);
const paralleles = Number(values.paralleles);
if (!Number.isInteger(paralleles) || paralleles < 1) throw new Error(`--paralleles : un entier positif, pas « ${values.paralleles} »`);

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
    // Les réponses d’Iris consultent le back-office avec ses outils
    const backOffice = values.reponses ? creerBackOffice({ journal: () => {} }) : undefined;
    await backOffice?.listen({ host: "127.0.0.1", port: PORT_BACK_OFFICE });
    try {
      const resultat = await evaluerConversations({
        jeu,
        modeleTri: values["modele-tri"],
        promptTri: values["prompt-tri"],
        reponses: values.reponses,
        juge: values.juge,
        paralleles,
        etiquette: values.etiquette,
        surAvancement: avancement,
      });
      const { configuration } = resultat;
      console.log(
        `Jeu : ${configuration.jeu} · tri : ${configuration.modeleTri}, ${configuration.promptTri} (${configuration.empreintePromptTri})${configuration.reponses ? ` · réponses : ${configuration.modeleReponse}, juge : ${configuration.juge}` : ""}\n`,
      );
      for (const cas of resultat.cas) console.log(ligneDuCas(cas));
      const echantillon = resultat.cas.filter(({ reponse }) => reponse);
      if (echantillon.length) console.log(`\nL’échantillon des réponses\n\n${echantillon.map(blocDeLaReponse).join("\n\n")}`);
      console.log(`\n${resumeDesConversations(resultat)}`);
      console.log(`\nRésultat : ${ecrireResultat(resultat)}`);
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

  default:
    console.log(
      [
        "Le banc d’essai d’Iris : npm run banc -- <commande>",
        "  jeu             la composition du jeu d’essai, sans appel à l’API",
        "  conversations   le tri et la suite de chaque conversation, notés (--reponses : l’échantillon des réponses aussi)",
        "  calibrer        le juge contre les étiquettes de banc/etiquettes.json",
      ].join("\n"),
    );
    if (commande !== "aide") process.exitCode = 1;
}
