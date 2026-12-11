import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  type AppelEnAttente,
  dollars,
  type EtatBudget,
  instruire,
  lireIdentifiants,
  plafondSuivant,
  resumerAppel,
  resumerUsage,
} from "./agent-gere.ts";
import { budgetDeReclamation, chargerBoutique } from "./boutiques.ts";
import { objectifDuDossier } from "./grille.ts";
import { apercuRemboursement, REMBOURSER } from "./outils-personnalises.ts";
import { enregistrerFiche, FICHE, ficheDuDossier, memoireDuClient } from "./memoire.ts";
import { mentionsManquantes, mentionsObligatoires } from "./mentions.ts";
import { chargerDossier } from "./reclamations.ts";
import { COURRIER, DECISION } from "./sorties.ts";
import { creerClient } from "./client.ts";

// Instruit un dossier de réclamation avec Iris Réclamations, l’agent géré créé
// par ant apply (ses ID sont dans claude-lock.json) :
//   npm run instruire -- KS-104950
// La session reçoit la mémoire du client (src/memoire.ts), créée à son
// premier dossier, en lecture seule : les fiches des dossiers déjà instruits.
// La fiche de ce dossier n’y entre qu’après la validation du conseiller. Elle reçoit aussi
// un objectif : decision.md et courrier.md conformes à la grille de la
// boutique (boutiques/<slug>/grille.md), jugés par un correcteur séparé.
// --version épingle la session sur une version de l’agent :
//   npm run instruire -- KS-104950 --version 1
// --budget fixe le plafond de la session en dollars (celui de la boutique par défaut) :
//   npm run instruire -- KS-104950 --budget 0.05
// Quand l’agent déclare le serveur MCP du back-office, MCP_KALYO_SHOP_SECRET
// (dans .env) signe le jeton que la session reçoit par son coffre.
// Un appel qui attend un accord, ou un budget atteint, se pose au conseiller
// dans le terminal ; la réponse peut aussi arriver par l’entrée standard :
//   printf 'o\n' | npm run instruire -- KS-104950
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { version: { type: "string" }, budget: { type: "string" } },
});
const dossier = chargerDossier(positionals[0] ?? "KS-104950");
const anthropic = creerClient();

// Le budget tapé en dollars, au cent près, devient des cents
const Dollars = z
  .string()
  .regex(/^\d+(\.\d{1,2})?$/, "--budget attend un montant en dollars, comme 0.50")
  .transform((texte) => Math.round(Number(texte) * 100))
  .refine((cents) => cents > 0, "--budget doit dépasser 0");
// Sans --budget, le plafond de la boutique du dossier (boutiques/<slug>.json)
const budget = values.budget ? Dollars.parse(values.budget) : budgetDeReclamation(chargerBoutique(dossier.boutique));

// Les réponses du conseiller, ligne à ligne : l’itérateur garde les lignes
// arrivées avant la question
const entree = createInterface({ input: process.stdin });
const lignes = entree[Symbol.asyncIterator]();
async function demander(question: string): Promise<boolean> {
  process.stdout.write(`${question} [o/N] `);
  const { value, done } = await lignes.next();
  const reponse = done ? "" : String(value).trim();
  // Une réponse arrivée par l’entrée standard ne s’affiche pas d’elle-même
  if (!process.stdin.isTTY) process.stdout.write(`${reponse}\n`);
  return /^o(ui)?$/i.test(reponse);
}

// Un remboursement se valide sur le montant que calcule le back-office ; les
// autres appels, sur leur résumé
function accorder({ nom, entree: argument }: AppelEnAttente): Promise<boolean> {
  const apercu = nom === REMBOURSER ? apercuRemboursement(dossier, argument) : undefined;
  if (apercu) return demander(`${apercu}\nValider ce remboursement ?`);
  return demander(`Accorder ${resumerAppel(nom, argument)} ?`);
}

async function relever(etat: EtatBudget): Promise<number | undefined> {
  const propose = plafondSuivant(etat);
  const oui = await demander(`Budget atteint : ${dollars(etat.depense)} dépensés sur ${dollars(etat.plafond)}. Relever le plafond à ${dollars(propose)} ?`);
  return oui ? propose : undefined;
}

const version = values.version ? Number(values.version) : undefined;
const secret = process.env.MCP_KALYO_SHOP_SECRET;
try {
  const { store, cree } = await memoireDuClient(anthropic, dossier);
  console.log(`Mémoire ${store.id} : ${store.name}${cree ? ", créée pour ce premier dossier" : ""}`);
  const { usage, sorties } = await instruire(anthropic, lireIdentifiants(), dossier, { version, secret, accorder, budget, relever, memoire: store, objectif: objectifDuDossier(dossier) });
  // Le courrier est-il au format de la boutique du dossier ? Ses mentions
  // obligatoires, relues dans le modèle de la Skill
  const courrier = sorties.find((sortie) => sortie.nom === COURRIER);
  if (courrier) {
    const manquantes = mentionsManquantes(dossier.boutique, readFileSync(courrier.chemin, "utf8"));
    const total = mentionsObligatoires(dossier.boutique).length;
    console.log(
      manquantes.length
        ? `${COURRIER} : ${manquantes.length} mention(s) obligatoire(s) de ${dossier.boutique} manquante(s) :\n${manquantes.map((m) => `  - ${m}`).join("\n")}`
        : `${COURRIER} : les ${total} mentions obligatoires de ${dossier.boutique} y sont`,
    );
  }
  console.log(resumerUsage(usage));
  // La validation du conseiller : la fiche rédigée par l’agent n’entre dans la
  // mémoire du client que si la décision est validée
  const fiche = sorties.find((sortie) => sortie.nom === FICHE);
  const decision = sorties.find((sortie) => sortie.nom === DECISION);
  if (fiche && decision) {
    const verdict = readFileSync(decision.chemin, "utf8").split("\n")[0];
    if (await demander(`${verdict}. Le conseiller valide-t-il la décision ?`)) {
      const memoire = await enregistrerFiche(anthropic, store, dossier, readFileSync(fiche.chemin, "utf8"));
      console.log(`Fiche ${ficheDuDossier(dossier)} enregistrée dans ${store.name} (${memoire.id})`);
    } else {
      console.log(`Décision non validée : rien n’entre dans la mémoire de ${dossier.client}`);
    }
  }
} finally {
  entree.close();
}
