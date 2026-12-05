import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as attendre } from "node:timers/promises";
import type Anthropic from "@anthropic-ai/sdk";
import type { BetaFileMetadata } from "@anthropic-ai/sdk/resources/beta/files";

// Ce que l’agent écrit dans ce dossier du bac à sable remonte dans l’API Files,
// rattaché à sa session
export const RACINE_SORTIES = "/mnt/session/outputs";

// La décision et le courrier : tant qu’ils ne sont pas listés tous les deux,
// les sorties ne sont pas toutes là
export const DECISION = "decision.md";
export const COURRIER = "courrier.md";

export interface Sortie {
  nom: string;
  taille: number;
  chemin: string;
}

// Liste les fichiers de la session (scope_id), puis télécharge ses sorties
// dans dossier/, vidé d’abord s’il y a quelque chose à y mettre. Elles
// arrivent parfois quelques secondes après le repos de la session, et pas
// toutes ensemble : la liste est relue tant que la décision ou le courrier y
// manquent, puis jusqu’à ce que deux lectures de suite rendent les mêmes
// fichiers. Les pièces montées ont aussi leur
// copie rattachée à la session ; elles ne se téléchargent pas, et restent.
export async function recupererSorties(
  client: Anthropic,
  session: string,
  dossier: string,
  { attente = 2000, essais = 10 }: { attente?: number; essais?: number } = {},
): Promise<Sortie[]> {
  let fichiers: BetaFileMetadata[] = [];
  let precedente = "";
  for (let essai = 1; essai <= essais; essai += 1) {
    fichiers = [];
    // Le filtre scope_id demande l’en-tête bêta des agents gérés, que
    // client.beta.files n’ajoute pas de lui-même
    for await (const fichier of client.beta.files.list({ scope_id: session, betas: ["managed-agents-2026-04-01"] })) {
      fichiers.push(fichier);
    }
    const lecture = fichiers.map((fichier) => fichier.id).sort().join(" ");
    const attendues = [DECISION, COURRIER].every((nom) => fichiers.some((fichier) => fichier.filename === nom));
    if ((attendues && lecture === precedente) || essai === essais) break;
    precedente = lecture;
    await attendre(attente);
  }

  const telechargeables = fichiers.filter((fichier) => fichier.downloadable !== false);
  if (telechargeables.length === 0) return [];
  rmSync(dossier, { recursive: true, force: true });
  mkdirSync(dossier, { recursive: true });
  const sorties: Sortie[] = [];
  for (const fichier of telechargeables) {
    const contenu = await client.files.download(fichier.id);
    const chemin = join(dossier, basename(fichier.filename));
    writeFileSync(chemin, Buffer.from(await contenu.arrayBuffer()));
    sorties.push({ nom: fichier.filename, taille: fichier.size_bytes, chemin });
  }
  return sorties;
}
