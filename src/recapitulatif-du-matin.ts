import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsSession } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { analyserDecision, type Decision, listerFile, VERDICTS } from "./file-de-nuit.ts";
import { dansUnSpan } from "./traces.ts";

// Le récapitulatif du matin, boutique par boutique : les décisions de la nuit
// à valider, les comptes par motif et par transporteur, l’écart avec la nuit
// d’avant, puis quelques phrases écrites par Claude à partir de ces seuls
// chiffres. Tout se lit dans la file de nuit : le récapitulatif se prépare là
// où arrivent les webhooks, sans le reste du projet.

export const MODELE_RECAPITULATIF = "claude-opus-5-5";

export interface DecisionAValider {
  dossier: string;
  verdict: Decision["verdict"];
  motif: Decision["motif"];
  mesure: string;
}

export interface Comptes {
  boutique: string;
  nom: string;
  journee: string;
  dossiers: number;
  verdicts: Record<string, number>;
  parMotif: Record<string, number>;
  parTransporteur: Record<string, number>;
  // Déposés sans décision, ou avec une décision hors format
  nonCouverts: string[];
  aValider: DecisionAValider[];
}

// L’écart avec la nuit d’avant : un nombre par motif et par transporteur,
// positif quand il y en a plus que la veille
export interface Ecart {
  veille: string;
  dossiers: number;
  parMotif: Record<string, number>;
  parTransporteur: Record<string, number>;
}

// Ce que Claude écrit pour une boutique
export const schemaRecapitulatif = z.object({
  resume: z.string(),
  tendances: z.array(z.string()),
});

export interface Recapitulatif extends Comptes {
  ecart: Ecart | null;
  resume: string;
  tendances: string[];
  // Faux quand le texte de Claude citait un nombre absent des données : le
  // récapitulatif garde alors les seuls chiffres. Ce qu’il citait reste dans
  // ecarte, pour le journal, jamais dans le message
  verifie: boolean;
  ecarte: string[];
}

// La boutique et le transporteur d’un dossier de la file, tels que
// dossierDeNuit (src/file-de-nuit.ts) les écrit
export function lireDossierDeNuit(texte: string) {
  const boutique = texte.match(/^- Boutique : (.+) \(([a-z-]+)\)$/m);
  const transporteur = texte.match(/^## Suivi du colis\n\n- (.+), colis /m)?.[1] ?? "non expédiée";
  if (!boutique?.[1] || !boutique[2]) throw new Error("dossier sans boutique");
  return { nom: boutique[1], boutique: boutique[2], transporteur };
}

const compter = (liste: string[]) => {
  const comptes: Record<string, number> = {};
  for (const valeur of liste) comptes[valeur] = (comptes[valeur] ?? 0) + 1;
  return comptes;
};

const ORDRE_DES_VERDICTS = Object.fromEntries(VERDICTS.map((verdict, rang) => [verdict, rang]));

// Les comptes d’une journée, boutique par boutique, depuis les dossiers et les
// décisions de la file (contenu de chaque fichier, par chemin)
export function compterJournee(journee: string, deposes: Map<string, string>, instruites: Map<string, string>): Comptes[] {
  const parBoutique = new Map<string, { nom: string; dossiers: string[]; transporteurs: string[]; decisions: DecisionAValider[]; nonCouverts: string[] }>();
  for (const [chemin, texte] of [...deposes].sort(([a], [b]) => a.localeCompare(b))) {
    const dossier = chemin.split("/").at(-1)?.replace(/\.md$/, "") ?? chemin;
    const { nom, boutique, transporteur } = lireDossierDeNuit(texte);
    const ligne = parBoutique.get(boutique) ?? { nom, dossiers: [], transporteurs: [], decisions: [], nonCouverts: [] };
    ligne.dossiers.push(dossier);
    ligne.transporteurs.push(transporteur);
    const decision = instruites.get(`/instruites/${journee}/${dossier}.md`);
    try {
      if (decision === undefined) throw new Error("sans décision");
      const { verdict, motif, mesure } = analyserDecision(decision);
      ligne.decisions.push({ dossier, verdict, motif, mesure });
    } catch {
      ligne.nonCouverts.push(dossier);
    }
    parBoutique.set(boutique, ligne);
  }
  return [...parBoutique].map(([boutique, { nom, dossiers, transporteurs, decisions, nonCouverts }]) => ({
    boutique,
    nom,
    journee,
    dossiers: dossiers.length,
    verdicts: compter(decisions.map(({ verdict }) => verdict)),
    parMotif: compter(decisions.map(({ motif }) => motif)),
    parTransporteur: compter(transporteurs),
    nonCouverts,
    aValider: decisions.sort((a, b) => (ORDRE_DES_VERDICTS[a.verdict] ?? 0) - (ORDRE_DES_VERDICTS[b.verdict] ?? 0) || a.dossier.localeCompare(b.dossier)),
  }));
}

const difference = (aujourdhui: Record<string, number>, veille: Record<string, number>) =>
  Object.fromEntries([...new Set([...Object.keys(aujourdhui), ...Object.keys(veille)])].map((cle) => [cle, (aujourdhui[cle] ?? 0) - (veille[cle] ?? 0)]));

export function ecartAvecLaVeille(aujourdhui: Comptes, veille: Comptes | undefined): Ecart | null {
  if (!veille) return null;
  return {
    veille: veille.journee,
    dossiers: aujourdhui.dossiers - veille.dossiers,
    parMotif: difference(aujourdhui.parMotif, veille.parMotif),
    parTransporteur: difference(aujourdhui.parTransporteur, veille.parTransporteur),
  };
}

// Ce que Claude reçoit pour une boutique : ses comptes, ceux de la veille,
// l’écart, et ses décisions. Rien d’autre
export function donneesDeLaBoutique(comptes: Comptes, veille: Comptes | undefined, ecart: Ecart | null) {
  const { aValider, ...chiffres } = comptes;
  return { ...chiffres, veille: veille ? { journee: veille.journee, dossiers: veille.dossiers, parMotif: veille.parMotif, parTransporteur: veille.parTransporteur } : null, ecart, decisions: aValider };
}

// Les nombres d’un texte, sans les numéros de dossier ; « 89,90 » et « 89.9 »
// sont le même nombre
const DOSSIER = /KS-\d{6}(?:-\d+)?/g;
const nombres = (texte: string) =>
  (texte.replace(DOSSIER, " ").match(/\d+(?:[.,]\d+)?/g) ?? []).map((nombre) => Number(nombre.replace(",", ".")));

// Ce que le texte de Claude cite sans l’avoir reçu : un nombre absent des
// données, ou un dossier d’une autre boutique. Vide quand tout est fondé
export function nombresInventes(texte: string, donnees: unknown, dossiers: string[]): string[] {
  const json = JSON.stringify(donnees);
  // Zéro passe toujours : « contre 0 la veille » pour un motif absent de la veille
  const permis = new Set([0, ...nombres(json)]);
  const inventes = nombres(texte).filter((nombre) => !permis.has(nombre)).map(String);
  const autres = (texte.match(DOSSIER) ?? []).filter((dossier) => !dossiers.includes(dossier));
  return [...new Set([...inventes, ...autres])];
}

const SYSTEME = readFileSync("prompts/recapitulatif.md", "utf8");

// Fait écrire par Claude le récapitulatif d’une boutique, puis le vérifie
export async function rediger(client: Anthropic, comptes: Comptes, veille: Comptes | undefined): Promise<Recapitulatif> {
  return dansUnSpan("recapitulatif.boutique", { "kalyo.boutique": comptes.boutique, "kalyo.journee": comptes.journee }, async (span) => {
    const ecart = ecartAvecLaVeille(comptes, veille);
    const donnees = donneesDeLaBoutique(comptes, veille, ecart);
    const reponse = await client.messages.parse(
      {
        model: MODELE_RECAPITULATIF,
        max_tokens: 2000,
        system: SYSTEME,
        messages: [{ role: "user", content: `<donnees>\n${JSON.stringify(donnees, null, 2)}\n</donnees>` }],
        output_config: { effort: "low", format: zodOutputFormat(schemaRecapitulatif) },
      },
      { openTelemetry: { conversationId: `recapitulatif-${comptes.journee}-${comptes.boutique}` } },
    );
    const texte = reponse.parsed_output;
    const dossiers = [...comptes.aValider.map(({ dossier }) => dossier), ...comptes.nonCouverts];
    const inventes = texte ? nombresInventes([texte.resume, ...texte.tendances].join("\n"), donnees, dossiers) : ["une réponse illisible"];
    span.setAttribute("kalyo.verifie", inventes.length === 0);
    if (!texte || inventes.length) {
      const resume = "Le texte rédigé citait un élément absent des données : il est écarté, les chiffres suivent.";
      return { ...comptes, ecart, resume, tendances: [], verifie: false, ecarte: inventes };
    }
    return { ...comptes, ecart, ...texte, verifie: true, ecarte: [] };
  });
}

// Le contenu des fichiers de la file sous un préfixe, par chemin
async function lireFile(client: Anthropic, store: string, prefixe: string) {
  const fichiers = new Map<string, string>();
  for await (const fichier of client.beta.memoryStores.memories.list(store, { path_prefix: prefixe, view: "full" })) {
    if (fichier.type === "memory") fichiers.set(fichier.path, fichier.content ?? "");
  }
  return fichiers;
}

const lendemain = (journee: string, jours: number) => {
  const date = new Date(`${journee}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + jours);
  return date.toISOString().slice(0, 10);
};

// Le récapitulatif d’une journée : les comptes du jour et de la veille, lus
// dans la file, puis un texte par boutique
export function preparerRecapitulatif(client: Anthropic, store: string, journee: string): Promise<Recapitulatif[]> {
  return dansUnSpan("recapitulatif.preparer", { "kalyo.journee": journee }, async () => {
    const veille = lendemain(journee, -1);
    const comptes = compterJournee(journee, await lireFile(client, store, `/a-instruire/${journee}/`), await lireFile(client, store, `/instruites/${journee}/`));
    const comptesDeLaVeille = compterJournee(veille, await lireFile(client, store, `/a-instruire/${veille}/`), await lireFile(client, store, `/instruites/${veille}/`));
    const recapitulatifs: Recapitulatif[] = [];
    for (const boutique of comptes) {
      recapitulatifs.push(await rediger(client, boutique, comptesDeLaVeille.find(({ boutique: slug }) => slug === boutique.boutique)));
    }
    return recapitulatifs;
  });
}

// La journée qu’une nuit vient d’instruire : la dernière déposée dans la file
// (/a-instruire/<journée>/), quelle que soit l’heure où la nuit a tourné
export async function derniereJournee(client: Anthropic, store: string): Promise<string | undefined> {
  const journees = [...(await listerFile(client, store, "/a-instruire/")).keys()].map((chemin) => chemin.split("/")[2] ?? "");
  return journees.sort().at(-1);
}

const PLURIELS: Record<string, string> = { recevable: "recevables", "non recevable": "non recevables", "à compléter": "à compléter" };
// « 13 recevables, 1 non recevable, 3 à compléter »
export const decrireVerdicts = (verdicts: Record<string, number>) =>
  VERDICTS.map((verdict) => `${verdicts[verdict] ?? 0} ${(verdicts[verdict] ?? 0) > 1 ? PLURIELS[verdict] : verdict}`).join(", ");
const enLigne = (comptes: Record<string, number>) =>
  Object.entries(comptes)
    .sort(([, a], [, b]) => b - a)
    .map(([cle, nombre]) => `${cle} ${nombre}`)
    .join(", ");
const signe = (nombre: number) => (nombre > 0 ? `+${nombre}` : String(nombre));

// Le message à l’équipe d’une boutique, en texte : ses seuls dossiers
export function texteDuMessage(recapitulatif: Recapitulatif): string {
  const { nom, journee, dossiers, verdicts, parMotif, parTransporteur, ecart, nonCouverts, aValider, resume, tendances } = recapitulatif;
  const date = new Date(`${journee}T12:00:00Z`).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "full" });
  const lignes = [
    `Bonjour l’équipe ${nom},`,
    "",
    `Iris a instruit cette nuit les réclamations déposées le ${date} : ${dossiers} dossier${dossiers > 1 ? "s" : ""}.`,
    "",
    resume,
    ...(tendances.length ? ["", "Tendances :", ...tendances.map((tendance) => `- ${tendance}`)] : []),
    "",
    `Décisions : ${decrireVerdicts(verdicts)}.`,
    `Par motif : ${enLigne(parMotif)}.`,
    `Par transporteur : ${enLigne(parTransporteur)}.`,
  ];
  if (ecart) {
    const motifs = Object.entries(ecart.parMotif).filter(([, nombre]) => nombre);
    lignes.push(`Écart avec la veille : ${signe(ecart.dossiers)} dossiers${motifs.length ? ` (${motifs.map(([motif, nombre]) => `${motif} ${signe(nombre)}`).join(", ")})` : ""}.`);
  }
  if (nonCouverts.length) lignes.push(`Sans décision : ${nonCouverts.join(", ")}.`);
  lignes.push("", "À valider dans le back-office, écran Réclamations :");
  for (const { dossier, verdict, motif, mesure } of aValider) lignes.push(`- ${dossier} · ${verdict} · ${motif} · ${mesure}`);
  lignes.push("", "Ce sont des propositions : la décision reste la vôtre.", "", "Iris");
  return `${lignes.join("\n")}\n`;
}

// Un en-tête en UTF-8 (RFC 2047) : les accents passent dans un e-mail
const enTete = (texte: string) => (/^[\x20-\x7e]*$/.test(texte) ? texte : `=?UTF-8?B?${Buffer.from(texte, "utf8").toString("base64")}?=`);

// Le message au format .eml, prêt pour un serveur d’envoi ; en local, il est
// seulement déposé dans un dossier
export function messageEml(recapitulatif: Recapitulatif, date = new Date()): string {
  const sujet = `Le récapitulatif du matin : ${recapitulatif.dossiers} réclamations instruites cette nuit`;
  return [
    `From: ${enTete("Iris")} <iris@kalyo.example>`,
    `To: ${enTete(`Équipe ${recapitulatif.nom}`)} <equipe@${recapitulatif.boutique}.example>`,
    `Subject: ${enTete(sujet)}`,
    `Date: ${date.toUTCString().replace("GMT", "+0000")}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    texteDuMessage(recapitulatif),
  ].join("\r\n");
}

// Range le récapitulatif pour le back-office, et dépose un message par
// boutique : donnees/recapitulatifs/<journée>.json, donnees/envois/*.eml
export function enregistrer(recapitulatifs: Recapitulatif[], journee: string, dossier = "donnees") {
  // Une journée sans dossier n’écrit rien : le back-office garde le dernier
  // récapitulatif utile
  if (!recapitulatifs.length) return { fichier: null, envois: [] };
  mkdirSync(join(dossier, "recapitulatifs"), { recursive: true });
  mkdirSync(join(dossier, "envois"), { recursive: true });
  const fichier = join(dossier, "recapitulatifs", `${journee}.json`);
  writeFileSync(fichier, `${JSON.stringify({ journee, prepareLe: new Date().toISOString(), boutiques: recapitulatifs }, null, 2)}\n`);
  const envois = recapitulatifs.map((recapitulatif) => {
    const chemin = join(dossier, "envois", `${journee}-${recapitulatif.boutique}.eml`);
    writeFileSync(chemin, messageEml(recapitulatif));
    return chemin;
  });
  return { fichier, envois };
}

// Quand une nuit a fini son travail (le récepteur des webhooks) : la file est
// celle que sa session a montée, la journée la dernière déposée dans la file
export async function recapitulatifDeLaNuit(client: Anthropic, session: BetaManagedAgentsSession, dossier = "donnees") {
  const file = session.resources.find((ressource) => ressource.type === "memory_store");
  if (file?.type !== "memory_store") throw new Error(`la session ${session.id} n’a pas de file de nuit`);
  const journee = await derniereJournee(client, file.memory_store_id);
  if (!journee) return { journee: null, fichier: null, envois: [] };
  return { journee, ...enregistrer(await preparerRecapitulatif(client, file.memory_store_id, journee), journee, dossier) };
}
