import Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsDeploymentRun } from "@anthropic-ai/sdk/resources/beta/deployment-runs";
import { decrireExecution } from "./deploiement.ts";
import { lireIdentifiantsNuit } from "./file-de-nuit.ts";
import { type BilanSession, couvertureParJournee, decrireBilan, relireSession, taux } from "./suivi-executions.ts";

// Les exécutions du traitement de nuit et ce qu’elles ont donné :
//   npm run executions               toutes, puis le bilan
//   npm run executions -- --en-echec celles qui n’ont pas créé de session
const anthropic = new Anthropic();
const { file, deploiement } = lireIdentifiantsNuit();
const enEchecSeulement = process.argv.includes("--en-echec");
const couper = (texte: string) => (texte.length > 120 ? `${texte.slice(0, 119)}…` : texte);

const executions: BetaManagedAgentsDeploymentRun[] = [];
for await (const execution of anthropic.beta.deploymentRuns.list({
  deployment_id: deploiement,
  ...(enEchecSeulement ? { has_error: true } : {}),
})) {
  executions.push(execution);
}

if (enEchecSeulement) {
  console.log(`Exécutions en échec : ${executions.length}`);
  for (const execution of executions) console.log(`${execution.id} · ${decrireExecution(execution)}`);
  for (const { error } of executions) if (error?.message) console.log(couper(`  ${error.type} : ${error.message}`));
} else {
  const sessions: BilanSession[] = [];
  console.log(`Exécutions du traitement de nuit : ${executions.length}\n`);
  for (const execution of executions) {
    console.log(`${execution.id} · ${decrireExecution(execution)}`);
    if (!execution.session_id) continue;
    const bilan = await relireSession(anthropic, execution.session_id);
    sessions.push(bilan);
    console.log(`  ${decrireBilan(bilan)}`);
    for (const fil of bilan.filsEnEchec) console.log(`  fil en échec : ${fil}`);
  }

  const terminees = sessions.filter(({ statut }) => statut !== "running" && statut !== "rescheduling");
  console.log("\nBilan");
  console.log(`  Exécutions en échec : ${taux(executions.filter(({ error }) => error).length, executions.length)}`);
  console.log(`  Sessions en échec : ${taux(terminees.filter(({ enEchec }) => enEchec).length, terminees.length)}`);
  console.log("  Dossiers non couverts, par journée déposée :");
  for (const [journee, { dossiers, nonCouverts }] of await couvertureParJournee(anthropic, file)) {
    const liste = nonCouverts.length ? ` : ${nonCouverts.join(", ")}` : "";
    console.log(couper(`    ${journee} : ${nonCouverts.length} sur ${dossiers}${liste}`));
  }
}
