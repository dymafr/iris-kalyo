import Anthropic from "@anthropic-ai/sdk";
import { lienConsole, resumerUsage } from "./agent-gere.ts";
import { coutParModele, decrireDeploiement, decrireExecution, lancerNuit } from "./deploiement.ts";
import { deposerJournee, dossiersDeLaJournee, lireDecisions, lireIdentifiantsNuit } from "./file-de-nuit.ts";
import { demarrerTraces } from "./traces.ts";

// Le traitement de nuit, depuis le terminal. Les ID du store et du
// déploiement viennent de claude-lock.json (npm run nuit:appliquer) :
//   npm run nuit -- deposer 2026-12-07    les dossiers du jour, dans la file
//   npm run nuit -- etat                  le déploiement et sa planification
//   npm run nuit -- lancer                une exécution tout de suite, suivie
//   npm run nuit -- pause | reprise       suspendre la planification, la rétablir
//   npm run nuit -- decisions 2026-12-07  les décisions de la nuit
// Avec OTEL_EXPORTER_OTLP_ENDPOINT, chaque commande se trace (src/traces.ts)
const [commande = "etat", argument] = process.argv.slice(2);
// Avant le client : ses requêtes se tracent dès la première
const traces = demarrerTraces("iris-nuit");
const anthropic = new Anthropic();
const { file, deploiement } = lireIdentifiantsNuit();

// Une journée s’écrit AAAA-MM-JJ
function journee(): string {
  if (!argument || !/^\d{4}-\d{2}-\d{2}$/.test(argument)) throw new Error(`npm run nuit -- ${commande} attend une journée, comme 2026-12-07`);
  return argument;
}
const jour = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "full" });
const couper = (texte: string, largeur: number) => (texte.length > largeur ? `${texte.slice(0, largeur - 1)}…` : texte);

switch (commande) {
  case "deposer": {
    const date = journee();
    const dossiers = dossiersDeLaJournee(date);
    console.log(`Journée du ${jour(date)} : ${dossiers.length} dossiers à déposer dans la file`);
    const { deposes, misAJour, dejaLa } = await deposerJournee(anthropic, file, date, dossiers);
    for (const path of deposes) console.log(`  + ${path}`);
    for (const path of misAJour) console.log(`  ~ ${path} (mis à jour)`);
    for (const path of dejaLa) console.log(`  = ${path} (déjà là)`);
    console.log(`${deposes.length} déposés, ${misAJour.length} mis à jour, ${dejaLa.length} déjà là.`);
    break;
  }
  case "etat": {
    for (const ligne of decrireDeploiement(await anthropic.beta.deployments.retrieve(deploiement))) console.log(ligne);
    let derniere = "aucune";
    for await (const execution of anthropic.beta.deploymentRuns.list({ deployment_id: deploiement, limit: 1 })) {
      derniere = decrireExecution(execution);
      break;
    }
    console.log(`Dernière exécution : ${derniere}`);
    break;
  }
  case "lancer": {
    console.log("Exécution lancée hors planning ; la session tourne déjà, le suivi commence.\n");
    const { execution, session, fils, runs, messages } = await lancerNuit(anthropic, deploiement, (ligne) => {
      if (ligne.genre !== "message") process.stdout.write(ligne.texte);
    });
    console.log(`\n${execution.id} · ${decrireExecution(execution)}`);
    console.log(lienConsole(session.id));
    console.log(`\n${messages.at(-1)?.trim() ?? "Aucun message."}\n`);
    for (const run of runs) {
      console.log(`Run « ${run.nom} » : ${[...run.phases.values()].join(", ")} ; ${run.fils} fils créés, ${run.filsTermines} finis ; ${run.resultat}`);
    }
    if (fils.length > 1) console.log("Coût des jetons par modèle, au prix public :");
    for (const [modele, { fils: nombre, dollars }] of coutParModele(fils)) {
      console.log(`  ${modele} : ${nombre} fil${nombre > 1 ? "s" : ""}, ${dollars.toFixed(2)} $`);
    }
    console.log(resumerUsage(session.usage));
    break;
  }
  case "pause":
  case "reprise": {
    const resultat =
      commande === "pause" ? await anthropic.beta.deployments.pause(deploiement) : await anthropic.beta.deployments.unpause(deploiement);
    for (const ligne of decrireDeploiement(resultat)) console.log(ligne);
    break;
  }
  case "decisions": {
    const date = journee();
    const { dossiers, decisions, sansDecision } = await lireDecisions(anthropic, file, date);
    console.log(`Journée du ${jour(date)} : ${dossiers.length} dossiers, ${decisions.length} décisions\n`);
    for (const { dossier, decision, erreur } of decisions) {
      if (!decision) {
        console.log(`${dossier} · décision illisible : ${erreur}`);
        continue;
      }
      const tete = `${dossier} · ${decision.verdict} · ${decision.motif} · `;
      console.log(`${tete}${couper(decision.mesure, 120 - tete.length)}`);
    }
    if (sansDecision.length) console.log(`\nSans décision : ${sansDecision.join(", ")}`);
    break;
  }
  default:
    throw new Error(`Commande inconnue : ${commande}. Commandes : deposer, etat, lancer, pause, reprise, decisions`);
}
await traces.arreter();
