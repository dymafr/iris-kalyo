import { parseArgs } from "node:util";
import { creerClient } from "./client.ts";
import { ajouterResultat, envoyerLots, lireLots, nouveauBilan } from "./lots.ts";
import { ecrireMois, FICHIER_MOIS, genererMois, lireMois, MOTIFS, type Motif } from "./mois.ts";

// Le bilan du mois, en lot :
//   npm run mois                         écrit les dix mille conversations de novembre (sans API)
//   npm run lots -- envoyer [--limite 20] un lot par boutique (les 20 premières conversations de chacune pour un essai)
//   npm run lots -- suivre               où en est chaque lot envoyé
//   npm run lots -- resultats            les raisons de contact, par boutique, et le coût

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    limite: { type: "string" },
    depuis: { type: "string" }, // les lots envoyés depuis cette date (AAAA-MM-JJ) ; tous sinon
  },
});
const commande = positionals[0];
const pourcent = (part: number, total: number) => `${total ? Math.round((part / total) * 100) : 0} %`;
const NOMS: Record<Motif, string> = {
  suivi: "suivi de commande",
  retour: "retour ou échange",
  abime: "produit abîmé à la livraison",
  conseil: "conseil sur un produit",
  facture: "facture et paiement",
  modification: "modifier une commande",
  panne: "panne et garantie",
  autre: "autre",
};

if (commande === "generer") {
  const conversations = genererMois();
  ecrireMois(conversations);
  console.log(`${conversations.length} conversations écrites dans ${FICHIER_MOIS}`);
  const parBoutique = Object.groupBy(conversations, (conversation) => conversation.boutique);
  for (const [boutique, liste] of Object.entries(parBoutique)) console.log(`  ${boutique} : ${liste?.length ?? 0}`);
  const messages = conversations.reduce((total, conversation) => total + conversation.messages.length, 0);
  console.log(`  ${messages} messages de clients`);
  console.log(`\nExemple (${conversations[0]?.id}) :`);
  for (const message of conversations[0]?.messages ?? []) console.log(`  Client : ${message}`);
  process.exit(0);
}

const anthropic = creerClient();
const lotsEnvoyes = () => lireLots().filter((lot) => !values.depuis || lot.envoyeLe >= values.depuis);

if (commande === "envoyer") {
  const limite = values.limite ? Number(values.limite) : undefined;
  if (limite !== undefined && !(limite > 0)) {
    console.error("--limite attend un nombre de conversations par boutique");
    process.exit(1);
  }
  const conversations = lireMois();
  const envoyes = await envoyerLots(anthropic, conversations, limite);
  for (const lot of envoyes) console.log(`Lot ${lot.id} envoyé : ${lot.boutique}, ${lot.requetes} conversation(s)`);
  console.log("\nnpm run lots -- suivre : où en est chaque lot ; la plupart finissent en moins d’une heure.");
} else if (commande === "suivre") {
  for (const envoye of lotsEnvoyes()) {
    const lot = await anthropic.messages.batches.retrieve(envoye.id);
    const { processing, succeeded, errored, canceled, expired } = lot.request_counts;
    const etat = lot.processing_status === "ended" ? `terminé le ${lot.ended_at}` : lot.processing_status === "in_progress" ? "en cours" : "en cours d’annulation";
    console.log(`${envoye.boutique} (${lot.id}) : ${etat}`);
    console.log(`  ${processing} en attente, ${succeeded} réussies, ${errored} en erreur, ${canceled} annulées, ${expired} expirées`);
  }
} else if (commande === "resultats") {
  const conversations = new Map(lireMois().map((conversation) => [conversation.id, conversation]));
  const bilan = nouveauBilan();
  for (const envoye of lotsEnvoyes()) {
    const lot = await anthropic.messages.batches.retrieve(envoye.id);
    if (lot.processing_status !== "ended") {
      console.log(`${envoye.boutique} (${lot.id}) : pas encore terminé, ses résultats attendront`);
      continue;
    }
    // Les résultats arrivent en JSONL, une ligne par requête, dans un ordre
    // quelconque : custom_id dit de quelle conversation il s’agit
    for await (const resultat of await anthropic.messages.batches.results(lot.id)) {
      ajouterResultat(bilan, resultat, conversations.get(resultat.custom_id));
    }
  }
  const { analysees } = bilan;
  console.log(`${analysees} conversation(s) analysée(s), ${bilan.enErreur} sans résultat\n`);
  console.log("Raisons de contact :");
  const raisons = MOTIFS.filter((motif) => bilan.parRaison[motif]).sort((a, b) => (bilan.parRaison[b] ?? 0) - (bilan.parRaison[a] ?? 0));
  for (const motif of raisons) {
    const nombre = bilan.parRaison[motif] ?? 0;
    const produits = Object.entries(bilan.produits[motif] ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 2);
    const cites = produits.length ? ` ; le plus cité : ${produits.map(([cle, fois]) => `${bilan.noms[cle] ?? cle} (${fois})`).join(", ")}` : "";
    console.log(`  ${NOMS[motif].padEnd(30)} ${String(nombre).padStart(5)}  ${pourcent(nombre, analysees).padStart(5)}${cites}`);
  }
  console.log("\nPar boutique :");
  for (const [boutique, compte] of Object.entries(bilan.parBoutique)) {
    const total = Object.values<number>(compte).reduce((somme, nombre) => somme + nombre, 0);
    const trois = (Object.entries(compte) as [Motif, number][]).sort((a, b) => b[1] - a[1]).slice(0, 3);
    console.log(`  ${boutique} : ${total} ; ${trois.map(([motif, nombre]) => `${NOMS[motif]} ${pourcent(nombre, total)}`).join(", ")}`);
  }
  console.log(`\nDemandes qui ont besoin d’un conseiller : ${bilan.conseiller} (${pourcent(bilan.conseiller, analysees)})`);
  const precisions = Object.entries(bilan.precisions).sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (precisions.length) console.log(`Raison « autre », le plus souvent : ${precisions.map(([cle, fois]) => `${bilan.noms[cle] ?? cle} (${fois})`).join(", ")}`);
  console.log(`Même raison que celle qui a fait écrire la conversation : ${pourcent(bilan.accord, analysees)}`);
  const { entree, ecriture, lecture, sortie } = bilan.jetons;
  console.log(`\nJetons : ${entree} en entrée hors cache, ${ecriture} écrits dans le cache, ${lecture} lus dans le cache, ${sortie} en sortie`);
  console.log(`Coût du lot : ${bilan.coutLot.toFixed(4)} $ ; les mêmes requêtes une par une : ${bilan.coutDirect.toFixed(4)} $`);
  if (analysees) console.log(`Par conversation : ${(bilan.coutLot / analysees).toFixed(6)} $`);
} else {
  console.error("Usage : npm run lots -- envoyer [--limite 20] | suivre | resultats");
  process.exit(1);
}
