import { parseArgs } from "node:util";

// Où passe le temps d’une réponse d’Iris, message par message :
//   npm run latence [-- --vitesse rapide] [--effort medium] [--repetitions 2]
// Pour chaque message : le tri, le temps jusqu’au premier mot de la réponse
// (ce que le client attend avant de voir quelque chose), le temps passé dans
// les outils, la durée totale, les jetons de sortie et leur débit, et le coût.
// --vitesse rapide envoie les réponses en fast mode (speed: "fast") ; --effort
// change l’effort des réponses (low par défaut, celui d’Iris).
//
// Comme le banc d’essai, la mesure ne touche à rien de ce que servent les vrais
// clients : une base en mémoire et le back-office de démonstration, lancé dans
// ce processus. Ces variables se posent avant tout import du code d’Iris.
process.env.IRIS_BASE = ":memory:";
const PORT_BACK_OFFICE = 3198;
process.env.KALYO_SHOP_URL = `http://127.0.0.1:${PORT_BACK_OFFICE}`;
delete process.env.MCP_KALYO_SHOP_URL;

const { values } = parseArgs({
  options: {
    vitesse: { type: "string", default: "standard" },
    effort: { type: "string", default: "low" },
    repetitions: { type: "string", default: "1" },
  },
});
if (values.vitesse !== "standard" && values.vitesse !== "rapide") throw new Error(`--vitesse : standard ou rapide, pas « ${values.vitesse} »`);
const vitesse = values.vitesse === "rapide" ? "fast" : "standard";
process.env.IRIS_VITESSE = values.vitesse;
process.env.IRIS_EFFORT = values.effort;
const repetitions = Number(values.repetitions);
if (!Number.isInteger(repetitions) || repetitions < 1) throw new Error(`--repetitions : un entier positif, pas « ${values.repetitions} »`);

const { creerBackOffice } = await import("../kalyo-shop/app.ts");
const { calculerCout } = await import("./cout.ts");
const { mediane } = await import("./couts.ts");
const { MODELE, repondreEnDirect } = await import("./repondre.ts");
const { comprendre, decrireSuite } = await import("./router.ts");
const { MODELE_TRI } = await import("./tri.ts");

// Trois messages qui prennent trois chemins : une question produit (le
// catalogue), un retard de colis (un outil), un double débit (un conseiller)
const MESSAGES = [
  { boutique: "atelier-lumen", client: "noe", question: "Bonjour, la lampe Dune existe dans une autre couleur ?" },
  { boutique: "atelier-lumen", client: "lea", question: "Ma commande KS-104823 n’est toujours pas arrivée, elle en est où ?" },
  { boutique: "atelier-lumen", client: "ines", question: "On m’a débité deux fois pour ma commande, vous pouvez regarder ?" },
];

interface Mesure {
  tri: number;
  premierMot: number; // depuis la fin du tri
  outils: number;
  total: number;
  sortie: number;
  debit: number; // jetons de sortie par seconde, sur tout le dernier tour
  cout: number;
  vitesses: string;
}

const backOffice = creerBackOffice({ journal: () => {} });
await backOffice.listen({ host: "127.0.0.1", port: PORT_BACK_OFFICE });
const mesures: Mesure[] = [];
try {
  for (let rang = 1; rang <= repetitions; rang++) {
    for (const { boutique, client, question } of MESSAGES) {
      // Une conversation neuve à chaque passage
      const demande = { boutique, client: `${client}-${rang}`, question };
      const debut = performance.now();
      const { suite, reponse: tri } = await comprendre(demande);
      const finDuTri = performance.now();
      let premierMot: number | undefined;
      const outils = new Map<string, number>();
      let dansLesOutils = 0;
      let finDernierOutil = 0;
      const { tours } = await repondreEnDirect(demande, suite, {
        surTexte: () => void (premierMot ??= performance.now()),
        surOutil: ({ etat, appel }) => {
          if (etat === "debut") outils.set(appel.id, performance.now());
          else {
            finDernierOutil = performance.now();
            dansLesOutils += finDernierOutil - (outils.get(appel.id) ?? finDernierOutil);
          }
        },
      });
      const fin = performance.now();
      const sortie = tours.reduce((total, tour) => total + tour.usage.output_tokens, 0);
      const dernier = tours.at(-1)?.usage.output_tokens ?? 0;
      const mesure: Mesure = {
        tri: finDuTri - debut,
        premierMot: (premierMot ?? fin) - finDuTri,
        outils: dansLesOutils,
        total: fin - debut,
        sortie,
        // Le dernier tour seulement : c’est lui qui écrit la réponse que lit le
        // client. Ses jetons de sortie comptent aussi sa réflexion, écrite avant
        // le premier mot : on les divise par la durée du tour entier, depuis la
        // fin du tri ou du dernier outil, attente du premier jeton comprise.
        debit: dernier / ((fin - Math.max(finDuTri, finDernierOutil)) / 1000),
        cout: calculerCout(MODELE_TRI, tri.usage) + tours.reduce((total, tour) => total + calculerCout(MODELE, tour.usage), 0),
        vitesses: [...new Set(tours.map((tour) => tour.usage.speed ?? "?"))].join(", "),
      };
      mesures.push(mesure);
      const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
      console.log(`${demande.client.padEnd(8)} ${decrireSuite(suite)}`);
      console.log(
        `  tri ${s(mesure.tri)} · premier mot ${s(mesure.premierMot)} · outils ${s(mesure.outils)} · total ${s(mesure.total)} · ${mesure.sortie} jetons de sortie (${tours.length} tour(s)), ~${Math.round(mesure.debit)} jetons/s · ${mesure.cout.toFixed(4)} $ · vitesse ${mesure.vitesses}`,
      );
    }
  }
} finally {
  await backOffice.close();
}

const med = (lire: (mesure: Mesure) => number) => mediane(mesures.map(lire));
console.log(`\nVitesse demandée : ${vitesse}, effort ${values.effort}, ${mesures.length} réponse(s). Médianes :`);
console.log(`  tri ${(med((m) => m.tri) / 1000).toFixed(1)} s · premier mot ${(med((m) => m.premierMot) / 1000).toFixed(1)} s · total ${(med((m) => m.total) / 1000).toFixed(1)} s · débit ~${Math.round(med((m) => m.debit))} jetons/s`);
console.log(`Coût : ${mesures.reduce((total, { cout }) => total + cout, 0).toFixed(4)} $`);
