import { DOCUMENTS_REQUIS, chargerBoutique, listerBoutiques, OUTILS_CONNUS, verifierBoutique } from "./boutiques.ts";

// Les boutiques d’Iris, telles que leur configuration les décrit :
//   npm run boutique -- verifier        chaque boutique : schéma, documents,
//                                       modèle du courrier, back-office
//   npm run boutique -- <slug>          la fiche lisible d’une boutique
// Rien n’appelle l’API.
const [commande] = process.argv.slice(2);
const euros = (dollars: number) => `${dollars.toFixed(2).replace(".", ",")} $`;

if (!commande || commande === "verifier") {
  const boutiques = listerBoutiques();
  console.log(`${boutiques.length} boutiques dans boutiques/\n`);
  let manquantes = 0;
  for (const slug of boutiques) {
    const manques = verifierBoutique(slug);
    if (manques.length === 0) {
      console.log(`✓ ${slug} : ${chargerBoutique(slug).nom}`);
      continue;
    }
    manquantes++;
    console.log(`✗ ${slug}`);
    for (const manque of manques) console.log(`    ${manque}`);
  }
  console.log(manquantes ? `\n${manquantes} boutique(s) à corriger.` : "\nToutes les boutiques sont prêtes.");
  process.exitCode = manquantes ? 1 : 0;
} else {
  const boutique = chargerBoutique(commande);
  const { plafonds } = boutique;
  const coupes = OUTILS_CONNUS.filter((outil) => !boutique.outils.includes(outil));
  console.log(`${boutique.nom} (${commande})`);
  console.log(`  activité : ${boutique.activite}`);
  console.log(`  ton : ${boutique.ton}, ${boutique.tutoiement ? "tutoiement" : "vouvoiement"}`);
  console.log(`  livraison : ${boutique.livraison}`);
  console.log(`  retours : ${boutique.retours}`);
  console.log(`  hors périmètre : ${boutique.horsPerimetre.length} sujets ; exemples : ${boutique.exemples.length}`);
  console.log(`  documents : ${DOCUMENTS_REQUIS.join(", ")}`);
  console.log(`  outils : ${boutique.outils.join(", ")}`);
  if (coupes.length) console.log(`  coupés : ${coupes.join(", ")}`);
  console.log(`  plafonds : ${plafonds.messagesParMinute} messages par minute, ${plafonds.longueurMessage} caractères par message`);
  console.log(`             réclamation : ${euros(plafonds.budgetReclamation)} par session ; dépense attendue : ${euros(plafonds.depenseMensuelle)} par mois`);
  console.log(`  courrier : skills/courrier-client/modeles/${boutique.courrier.modele}`);
  const { debut, marge, forfait } = boutique.facturation;
  console.log(`  facturation : depuis ${debut}, marge de ${marge} %, forfait de ${euros(forfait)} par mois`);
}
