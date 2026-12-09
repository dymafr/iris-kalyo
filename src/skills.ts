import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { calculerCout } from "./cout.ts";
import { MODELE } from "./repondre.ts";

// Une Skill est un dossier d’instructions (SKILL.md), de modèles et de scripts.
// Claude n’en voit d’abord que le nom et la description ; il lit SKILL.md
// quand la tâche s’y prête, puis les autres fichiers au besoin. Les Skills
// tournent dans le conteneur de l’exécution de code : la requête déclare les
// deux, la Skill dans container.skills, l’outil dans tools.

// La Skill pdf d’Anthropic. Une Skill d’Anthropic s’épingle par une date :
// celle de sa dernière version au 9 décembre 2026. "latest" suivrait chaque
// nouvelle version sans prévenir.
export const SKILL_PDF: Anthropic.SkillParams = { type: "anthropic", skill_id: "pdf", version: "20261201" };

// L’exécution de code, dernière version. Sans web_search ni web_fetch dans la
// requête, elle se facture au temps d’exécution : 5 minutes au moins par
// conteneur, au-delà de 1 550 heures offertes par mois à l’organisation
export const OUTIL_EXECUTION: Anthropic.CodeExecutionTool20260521 = {
  type: "code_execution_20260521",
  name: "code_execution",
};

// Une réponse peut s’arrêter en pause_turn quand le travail dure : on la
// renvoie telle quelle, au plus PAUSES_MAX fois
export const PAUSES_MAX = 10;

// Un fichier que le conteneur a rendu, puis téléchargé
export interface FichierRendu {
  id: string;
  nom: string;
  taille: number;
  chemin: string;
}

export interface Execution {
  reponses: Anthropic.Message[];
  conteneur: string | undefined;
  fichiers: FichierRendu[];
  cout: number;
}

// Les fichiers qu’une commande a laissés dans $OUTPUT_DIR : seule la commande
// Bash en rend, chacun avec son ID de l’API Files
export function fichiersRendus(contenu: Anthropic.ContentBlock[]): string[] {
  return contenu.flatMap((bloc) =>
    bloc.type === "bash_code_execution_tool_result" && bloc.content.type === "bash_code_execution_result"
      ? bloc.content.content.map((sortie) => sortie.file_id)
      : [],
  );
}

// Ce que Claude fait dans le conteneur, en une ligne : la commande lancée, ou
// le fichier lu ou écrit. C’est là qu’on voit la Skill se charger
export function resumerAction(bloc: Anthropic.ServerToolUseBlock): string {
  const { command, path } = bloc.input as { command?: string; path?: string };
  const ligne =
    bloc.name === "bash_code_execution" ? `$ ${command ?? ""}` : bloc.name === "text_editor_code_execution" ? `${command} ${path}` : bloc.name;
  const courte = ligne.replace(/\s+/g, " ").trim();
  return `[conteneur : ${courte.length > 100 ? `${courte.slice(0, 99)}…` : courte}]`;
}

// Envoie une consigne avec des Skills, renvoie la réponse tant qu’elle s’arrête
// en pause_turn, puis télécharge les fichiers rendus dans dossier/
export async function executerAvecSkills(
  client: Anthropic,
  {
    skills,
    consigne,
    systeme,
    dossier,
    afficher = (texte: string) => void process.stdout.write(texte),
  }: {
    skills: Anthropic.SkillParams[];
    consigne: string;
    systeme?: string;
    dossier: string;
    afficher?: (texte: string) => void;
  },
): Promise<Execution> {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: consigne }];
  const reponses: Anthropic.Message[] = [];
  let conteneur: string | undefined;
  for (let tour = 0; tour <= PAUSES_MAX; tour += 1) {
    const reponse = await client.messages
      .stream({
        model: MODELE,
        max_tokens: 16000,
        ...(systeme && { system: systeme }),
        // Le même conteneur d’un tour à l’autre : sans son ID, la suite
        // repartirait d’un conteneur neuf, sans les fichiers déjà écrits
        container: { ...(conteneur && { id: conteneur }), skills },
        tools: [OUTIL_EXECUTION],
        messages,
      })
      .finalMessage();
    reponses.push(reponse);
    conteneur = reponse.container?.id ?? conteneur;
    for (const bloc of reponse.content) {
      if (bloc.type === "server_tool_use") afficher(`${resumerAction(bloc)}\n`);
      else if (bloc.type === "text" && bloc.text.trim()) afficher(`${bloc.text.trim()}\n`);
    }
    if (reponse.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: reponse.content as Anthropic.ContentBlockParam[] });
  }

  // Les fichiers rendus, téléchargés par l’API Files sous leur nom
  const fichiers: FichierRendu[] = [];
  for (const id of reponses.flatMap((reponse) => fichiersRendus(reponse.content))) {
    const meta = await client.files.retrieveMetadata(id);
    const contenu = await client.files.download(id);
    mkdirSync(dossier, { recursive: true });
    const chemin = join(dossier, basename(meta.filename));
    writeFileSync(chemin, Buffer.from(await contenu.arrayBuffer()));
    fichiers.push({ id, nom: meta.filename, taille: meta.size_bytes, chemin });
  }
  const cout = reponses.reduce((total, reponse) => total + calculerCout(MODELE, reponse.usage), 0);
  return { reponses, conteneur, fichiers, cout };
}
