// Le mois simulé de npm run facture remplit une base en mémoire, jamais celle
// des conversations. Ce module est importé le premier : ESM évalue les imports
// dans l’ordre, et le journal des coûts ouvre sa base dès son chargement
// (src/conversations.ts lit IRIS_BASE à ce moment-là).
if (process.argv.includes("--simulation")) process.env.IRIS_BASE = ":memory:";
