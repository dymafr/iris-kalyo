import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { montant } from "./facture.ts";
import type { TableauDeBord } from "./tableau-de-bord.ts";

// Les alertes du tableau de bord : une règle par indicateur, chacune avec son
// seuil, écrit ici. npm run alertes les évalue sur le mois et dépose un
// message par boutique concernée dans donnees/envois/ : rien n’est envoyé.

export const SEUILS = {
  // La projection de fin de mois, en part de la dépense attendue
  projection: 0.8,
  // La hausse du coût par conversation sur 7 jours, en %
  hausse: 25,
};

export interface Alerte {
  // null : le traitement de nuit, qui sert toutes les boutiques
  boutique: string | null;
  nom: string;
  regle: "depense" | "projection" | "cout-conversation" | "nuit";
  message: string;
}

const pourcent = (part: number) => `${Math.round(100 * part)} %`;

export function evaluerAlertes(tableau: TableauDeBord): Alerte[] {
  const alertes: Alerte[] = [];
  for (const b of tableau.boutiques) {
    const { boutique, nom } = b;
    // La dépense : déjà au-delà de l’attendu, ou en route pour le dépasser
    if (b.depense > b.attendue) {
      alertes.push({ boutique, nom, regle: "depense", message: `Dépense du mois : ${montant(b.depense)}, au-delà des ${montant(b.attendue)} attendus (${pourcent(b.depense / b.attendue)})` });
    } else if (b.projection >= SEUILS.projection * b.attendue) {
      alertes.push({ boutique, nom, regle: "projection", message: `Projection de fin de mois : ${montant(b.projection)}, ${pourcent(b.projection / b.attendue)} des ${montant(b.attendue)} attendus` });
    }
    // Le coût d’une conversation qui grimpe : un prompt plus long, un cache perdu…
    if (b.evolution !== null && b.evolution > SEUILS.hausse) {
      alertes.push({ boutique, nom, regle: "cout-conversation", message: `Coût par conversation : +${b.evolution} % sur 7 jours` });
    }
  }
  // La nuit : une exécution sans session, ou une session en échec
  const { executions, executionsEnEchec, sessions, sessionsEnEchec } = tableau.nuit;
  if (executionsEnEchec + sessionsEnEchec > 0) {
    alertes.push({ boutique: null, nom: "Traitement de nuit", regle: "nuit", message: `${executionsEnEchec} exécution(s) en échec sur ${executions}, ${sessionsEnEchec} session(s) en échec sur ${sessions}` });
  }
  return alertes;
}

const enTete = (texte: string) => (/^[\x20-\x7e]*$/.test(texte) ? texte : `=?UTF-8?B?${Buffer.from(texte, "utf8").toString("base64")}?=`);

// Un message par boutique concernée (et un pour la nuit), adressé à l’équipe
// d’exploitation de Kalyo : donnees/envois/<mois>-alertes-<slug>.eml
export function deposerAlertes(alertes: Alerte[], mois: string, { dossier = "donnees", mention = "", date = new Date() } = {}): string[] {
  const parBoutique = Map.groupBy(alertes, (alerte) => alerte.boutique ?? "nuit");
  if (!parBoutique.size) return [];
  mkdirSync(join(dossier, "envois"), { recursive: true });
  return [...parBoutique].map(([cle, siennes]) => {
    const sujet = `${mention}Alertes ${mois} : ${siennes[0]?.nom}`;
    const chemin = join(dossier, "envois", `${mois}-alertes-${cle}.eml`);
    const message = [
      `From: ${enTete("Iris")} <iris@kalyo.example>`,
      `To: ${enTete("Exploitation Kalyo")} <exploitation@kalyo.example>`,
      `Subject: ${enTete(sujet)}`,
      `Date: ${date.toUTCString().replace("GMT", "+0000")}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      ...siennes.map((alerte) => `- ${alerte.message}`),
      "",
    ].join("\r\n");
    writeFileSync(chemin, message);
    return chemin;
  });
}
