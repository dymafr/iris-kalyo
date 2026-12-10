// Le banc d’essai d’Iris : un seul point d’entrée, une commande par usage.
//   npm run banc -- jeu                la composition du jeu d’essai, sans appel à l’API
//
// Le banc ne touche à rien de ce que servent les vrais clients. Ces variables
// se posent avant tout import du code d’Iris, qui les lit au chargement de
// ses modules : d’où les imports dynamiques plus bas.
// - La base des conversations : une base en mémoire, jamais donnees/iris.sqlite
process.env.IRIS_BASE = ":memory:";

const [commande = "aide"] = process.argv.slice(2);

switch (commande) {
  case "jeu": {
    const { decrireJeu } = await import("./banc/jeu.ts");
    console.log(decrireJeu());
    break;
  }
  default:
    console.log(
      [
        "Le banc d’essai d’Iris : npm run banc -- <commande>",
        "  jeu   la composition du jeu d’essai, sans appel à l’API",
      ].join("\n"),
    );
    if (commande !== "aide") process.exitCode = 1;
}
