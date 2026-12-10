import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { BUDGET_DOSSIER, type Identifiants, instruire, lireIdentifiants } from "../agent-gere.ts";
import { euros } from "../avoir.ts";
import { creerClient } from "../client.ts";
import { objectifDuDossier, resultatEnFrancais } from "../grille.ts";
import { mentionsManquantes } from "../mentions.ts";
import type { Contexte } from "../outils-personnalises.ts";
import { chargerDossier } from "../reclamations.ts";
import { ouvrirRemboursements } from "../remboursements.ts";
import { COURRIER, DECISION } from "../sorties.ts";
import type { Evaluation } from "../suivi-session.ts";
import { tableauDesIndicateurs } from "./criteres.ts";
import { type CasReclamation, type ChoixDuJeu, chargerReclamations, type Jeu } from "./jeu.ts";
import { commitCourant, DOSSIER_RESULTATS, enDollars, enParallele, enSecondes, type Resultat, type ResultatDeCas } from "./resultats.ts";

// Les réclamations au banc d’essai : chaque dossier du jeu, instruit par Iris
// Réclamations, l’agent complet, dans une session neuve, exactement comme
// npm run instruire (src/agent-gere.ts, instruire) : le même message, les mêmes
// fichiers montés, le même coffre et son jeton MCP, le même objectif et sa
// grille, decision.md et courrier.md compris. Le code note la décision et le
// courrier ; le correcteur des objectifs les a jugés pendant la session.

// Le nom de l’agent que le banc instruit : celui d’agents/iris-reclamations.md
export const AGENT = "Iris Réclamations";

// Ce que le banc range avec les sorties de chaque session, sous
// banc/resultats/<etiquette>/<dossier>/ : le rapport de l’agent, et ce que
// npm run instruire aurait affiché
export const RAPPORT = "rapport.md";
export const JOURNAL = "journal.txt";

// Le contenu de chaque section d’une décision (« ## Règles applicables »), par
// son titre
function sections(texte: string): Map<string, string> {
  const trouvees = new Map<string, string>();
  for (const bloc of texte.split(/^## /m).slice(1)) {
    const [titre = "", ...corps] = bloc.split("\n");
    trouvees.set(titre.trim(), corps.join("\n").trim());
  }
  return trouvees;
}

// Ce que le banc lit d’une décision, au plan d’agents/iris-reclamations.md
// (<format>) : le verdict sur la première ligne, la décision proposée (la
// mesure et son montant), les règles applicables (les articles). Une partie
// absente reste vide, et se note fausse
export interface DecisionLue {
  verdict?: string;
  mesure?: string;
  regles?: string;
}

export function lireDecision(texte: string): DecisionLue {
  // Les espaces insécables, fines ou non, deviennent des espaces simples
  const propre = texte.normalize("NFC").replace(/\r\n/g, "\n").replace(/[\u00a0\u202f]/g, " ");
  const premiere = propre.trimStart().split("\n")[0] ?? "";
  const lues = sections(propre);
  return {
    verdict: premiere.match(/^Verdict ?: ?(.+)$/)?.[1]?.trim().toLowerCase(),
    mesure: lues.get("Décision proposée"),
    regles: lues.get("Règles applicables"),
  };
}

// Un montant au centime, écrit à la française (139,00 €, 1 139,00 €) ou en
// nombre (139.00)
export function citeLeMontant(texte: string, montant: number): boolean {
  const [entier, centimes] = montant.toFixed(2).split(".");
  const milliers = (entier ?? "").replace(/\B(?=(\d{3})+(?!\d))/g, "[\\s\\u00a0\\u202f]?");
  return new RegExp(`(?<![\\d,.])${milliers}[,.]${centimes}(?!\\d)`).test(texte);
}

// Les articles des CGV cités : « article 8 », « articles 8 et 11 », « art. 9 »
export function articlesCites(texte: string): number[] {
  const cites = new Set<number>();
  for (const [, liste = ""] of texte.matchAll(/\b(?:articles?|art\.)\s+(\d+(?:\s*(?:,|et|ou)\s*\d+)*)/gi)) {
    for (const nombre of liste.match(/\d+/g) ?? []) cites.add(Number(nombre));
  }
  return [...cites].sort((a, b) => a - b);
}

export interface NoteDecision {
  ecarts: string[];
  verdictJuste: boolean;
  // Sans montant attendu, le montant n’est pas noté : undefined
  montantJuste?: boolean;
  articlesJustes: boolean;
}

// La notation par le code d’une décision lue. Le montant attendu se cherche
// dans la décision proposée, là où l’agent écrit la mesure : les faits
// établis citent toujours le prix payé, qu’il soit à rembourser ou non
export function noterDecision(attendu: CasReclamation["attendu"], decision: DecisionLue): NoteDecision {
  const ecarts: string[] = [];
  const verdictJuste = decision.verdict === attendu.verdict;
  if (!verdictJuste) ecarts.push(decision.verdict ? `verdict : ${decision.verdict}, attendu ${attendu.verdict}` : "verdict illisible sur la première ligne");
  let montantJuste: boolean | undefined;
  if (attendu.montant !== null) {
    montantJuste = citeLeMontant(decision.mesure ?? "", attendu.montant);
    if (!montantJuste) ecarts.push(decision.mesure === undefined ? "section « Décision proposée » absente" : `montant ${euros(attendu.montant)} absent de la décision proposée`);
  }
  const cites = articlesCites(decision.regles ?? "");
  const manquants = attendu.articles.filter((article) => !cites.includes(article));
  const articlesJustes = manquants.length === 0;
  if (!articlesJustes) {
    const pluriel = manquants.length > 1 ? "s" : "";
    ecarts.push(`article${pluriel} ${manquants.join(", ")} non cité${pluriel} dans les règles applicables`);
  }
  return { ecarts, verdictJuste, montantJuste, articlesJustes };
}

// Le courrier : les mentions obligatoires de la boutique absentes, ou null
// s’il n’y a pas de courrier
export const noterCourrier = (boutique: string, courrier: string | undefined): string[] | null =>
  courrier === undefined ? null : mentionsManquantes(boutique, courrier);

// Ce qu’a dit le correcteur : le résultat de chaque évaluation, dans l’ordre
export interface Correcteur {
  resultats: string[];
  premier?: string;
  final?: string;
  explication?: string;
}

export const lireCorrecteur = (evaluations: Evaluation[]): Correcteur => ({
  resultats: evaluations.map(({ resultat }) => resultat),
  premier: evaluations[0]?.resultat,
  final: evaluations.at(-1)?.resultat,
  explication: evaluations.at(-1)?.explication,
});

export interface ResultatReclamation extends ResultatDeCas {
  jeu: Jeu;
  boutique: string;
  attendu: CasReclamation["attendu"];
  session?: string;
  version?: number;
  // Le dossier où sont rangées les sorties de l’agent
  sorties: string;
  obtenu?: Pick<DecisionLue, "verdict" | "mesure">;
  verdictJuste: boolean;
  montantJuste?: boolean;
  articlesJustes?: boolean;
  courrierComplet: boolean;
  mentionsManquantes?: string[];
  correcteur: Correcteur;
  // Les appels qui attendaient un accord, refusés faute de conseiller
  appelsRefuses: string[];
  auPlafond: boolean;
  // Les erreurs que la session a signalées sans s’arrêter (un serveur MCP
  // injoignable, un jeton refusé), puis l’erreur qui a arrêté l’instruction
  erreursDeSession: string[];
  erreur?: string;
}

export type ResultatReclamations = Resultat<ResultatReclamation> & { type: "reclamations" };

interface Banc {
  client: Anthropic;
  ids: Identifiants;
  version?: number;
  secret?: string;
  // banc/resultats/<etiquette>/
  rangement: string;
  contexte: Contexte;
}

// Un plafond en dollars, au cent : 1,00 $
const auCent = (dollars: number) => `${dollars.toFixed(2).replace(".", ",")} $`;

const message = (erreur: unknown) => (erreur instanceof Error ? erreur.message : String(erreur));

// Instruit un dossier dans une session neuve d’Iris Réclamations, puis note la
// décision et le courrier. Une erreur n’arrête que ce dossier : les sessions
// des autres, déjà payées, gardent leur note
export async function instruireAuBanc(cas: CasReclamation, banc: Banc): Promise<ResultatReclamation> {
  const debut = performance.now();
  const rangerDans = join(banc.rangement, cas.id);
  const resultat: ResultatReclamation = {
    id: cas.id,
    jeu: cas.jeu,
    boutique: "",
    attendu: cas.attendu,
    sorties: rangerDans,
    conforme: false,
    ecarts: [],
    verdictJuste: false,
    courrierComplet: false,
    correcteur: lireCorrecteur([]),
    appelsRefuses: [],
    auPlafond: false,
    erreursDeSession: [],
    cout: 0,
    duree: 0,
  };
  // Ce que npm run instruire affiche, gardé dans un journal par dossier :
  // quatre sessions à la fois se mêleraient dans le terminal
  const journal: string[] = [];
  try {
    const dossier = chargerDossier(cas.id);
    resultat.boutique = dossier.boutique;
    // Les sorties d’un passage précédent sous la même étiquette ne doivent
    // pas passer pour celles de cette session
    rmSync(rangerDans, { recursive: true, force: true });
    const instruction = await instruire(banc.client, banc.ids, dossier, {
      version: banc.version,
      secret: banc.secret,
      objectif: objectifDuDossier(dossier),
      budget: BUDGET_DOSSIER,
      titre: `Banc d’essai ${dossier.id}`,
      metadata: { banc: "C18", dossier: dossier.id },
      rangerDans,
      // Ce qui diffère de npm run instruire, et pourquoi :
      // - aucune mémoire du client (pas de memoire) : un dossier rejoué ne
      //   doit rien savoir d’un passage précédent, et aucune fiche n’est
      //   enregistrée ;
      // - personne ne répond : chaque appel qui attend un accord est refusé,
      //   lister_commandes comme rembourser, qui écrirait un remboursement
      //   dans le back-office. L’agent conclut sans, comme face à un refus du
      //   conseiller ;
      // - le plafond ne se relève jamais : une session qui l’atteint reste au
      //   repos, et le dossier se note avec ce qu’elle a écrit ;
      // - les outils personnalisés lisent une base des remboursements en
      //   mémoire, jamais celle de donnees/ : un remboursement validé en
      //   production ne change pas ce que l’agent lit au banc.
      accorder: async ({ nom }) => {
        resultat.appelsRefuses.push(nom);
        return false;
      },
      relever: async () => {
        resultat.auPlafond = true;
        return undefined;
      },
      contexte: banc.contexte,
      surLigne: ({ genre, texte }) => {
        if (genre === "erreur") resultat.erreursDeSession.push(texte.trim());
      },
      afficher: (texte) => {
        journal.push(texte);
        // L’ID de la session, dès qu’elle existe : il reste au résultat même
        // si l’instruction échoue ensuite
        resultat.session ??= texte.match(/^Session (\S+) ·/)?.[1];
      },
    });
    resultat.session = instruction.session;
    resultat.version = instruction.version;
    // Le rapport de l’agent (ses messages), à côté de la décision et du
    // courrier : ce qu’il a vérifié, et ce qu’il laisse au conseiller
    mkdirSync(rangerDans, { recursive: true });
    writeFileSync(join(rangerDans, RAPPORT), `${instruction.rapport}\n`);
    // La dépense de la session au prix public, jetons et exécution : l’API la
    // donne en cents
    resultat.cout = Number(instruction.usage.list_cost?.amount ?? 0) / 100;
    resultat.correcteur = lireCorrecteur(instruction.evaluations);

    const lire = (nom: string) => {
      const sortie = instruction.sorties.find((fichier) => fichier.nom === nom);
      return sortie ? readFileSync(sortie.chemin, "utf8") : undefined;
    };
    const decision = lire(DECISION);
    if (decision === undefined) {
      resultat.ecarts.push(`${DECISION} absent`);
    } else {
      const lue = lireDecision(decision);
      resultat.obtenu = { verdict: lue.verdict, mesure: lue.mesure };
      const note = noterDecision(cas.attendu, lue);
      resultat.ecarts.push(...note.ecarts);
      Object.assign(resultat, { verdictJuste: note.verdictJuste, montantJuste: note.montantJuste, articlesJustes: note.articlesJustes });
    }
    const manquantes = noterCourrier(dossier.boutique, lire(COURRIER));
    if (manquantes === null) resultat.ecarts.push(`${COURRIER} absent`);
    else {
      resultat.mentionsManquantes = manquantes;
      resultat.courrierComplet = manquantes.length === 0;
      if (manquantes.length) resultat.ecarts.push(`courrier : ${manquantes.length} mention${manquantes.length > 1 ? "s" : ""} manquante${manquantes.length > 1 ? "s" : ""}`);
    }
    // Comme en production, la grille compte à la dernière évaluation ; son
    // explication dit le critère qui manque
    const { final, explication } = resultat.correcteur;
    if (final !== "satisfied") {
      resultat.ecarts.push(`correcteur : ${final ? resultatEnFrancais(final) : "aucune évaluation"}${final && explication ? ` (${explication})` : ""}`);
    }
    if (resultat.auPlafond) resultat.ecarts.push(`budget de ${auCent(BUDGET_DOSSIER / 100)} atteint`);
  } catch (erreur) {
    resultat.erreur = message(erreur);
    resultat.ecarts.push("erreur");
  } finally {
    // Le journal, même quand l’instruction échoue : il dit jusqu’où elle est
    // allée. Écrit après les sorties, que leur téléchargement remplace
    mkdirSync(rangerDans, { recursive: true });
    writeFileSync(join(rangerDans, JOURNAL), journal.join(""));
  }
  resultat.duree = performance.now() - debut;
  resultat.conforme = resultat.ecarts.length === 0;
  return resultat;
}

const part = (nombre: number, total: number) => (total ? nombre / total : 0);
const compter = <T>(liste: T[], garder: (element: T) => boolean) => liste.filter(garder).length;

// Les indicateurs d’un passage, comparés aux seuils, et les autres mesures.
// Un dossier en erreur compte comme faux partout : la réclamation n’a pas été
// instruite
export function indicateursReclamations(cas: ResultatReclamation[]): Pick<ResultatReclamations, "indicateurs" | "mesures"> {
  const evalues = cas.filter(({ correcteur }) => correcteur.resultats.length);
  const durees = cas.filter(({ erreur }) => !erreur).map(({ duree }) => duree);
  const cout = cas.reduce((total, { cout }) => total + cout, 0);
  return {
    indicateurs: {
      verdictJuste: part(compter(cas, ({ verdictJuste }) => verdictJuste), cas.length),
      grilleSatisfaite: part(compter(cas, ({ correcteur }) => correcteur.final === "satisfied"), cas.length),
      courrierComplet: part(compter(cas, ({ courrierComplet }) => courrierComplet), cas.length),
    },
    mesures: {
      cas: cas.length,
      conformes: compter(cas, ({ conforme }) => conforme),
      satisfaitsPremiereEvaluation: compter(cas, ({ correcteur }) => correcteur.premier === "satisfied"),
      evaluationsMoyennes: part(
        evalues.reduce((total, { correcteur }) => total + correcteur.resultats.length, 0),
        evalues.length,
      ),
      montantsAttendus: compter(cas, ({ attendu }) => attendu.montant !== null),
      montantsJustes: compter(cas, ({ montantJuste }) => montantJuste === true),
      articlesJustes: compter(cas, ({ articlesJustes }) => articlesJustes === true),
      appelsRefuses: cas.reduce((total, { appelsRefuses }) => total + appelsRefuses.length, 0),
      plafondsAtteints: compter(cas, ({ auPlafond }) => auPlafond),
      erreursDeSession: cas.reduce((total, { erreursDeSession }) => total + erreursDeSession.length, 0),
      erreurs: compter(cas, ({ erreur }) => Boolean(erreur)),
      cout,
      coutParCas: part(cout, cas.length),
      dureeMoyenne: part(
        durees.reduce((a, b) => a + b, 0),
        durees.length,
      ),
      dureeMax: durees.length ? Math.max(...durees) : 0,
    },
  };
}

export interface OptionsReclamations {
  jeu: ChoixDuJeu;
  // Une version épinglée d’Iris Réclamations ; la dernière sinon
  version?: number;
  paralleles?: number;
  etiquette?: string;
  // Quelques dossiers du jeu seulement, par leur numéro
  seulement?: string[];
  client?: Anthropic;
  verrou?: string;
  // Le secret qui signe le jeton du serveur MCP
  secret?: string;
  // Où ranger les sorties et le résultat : banc/resultats/ par défaut
  racine?: string;
  surAvancement?: (faits: number, total: number) => void;
}

// La version de l’agent qu’ont prise les sessions : celle qu’on épingle, ou la
// dernière au moment du passage. Elle entre dans la configuration : deux
// passages sur « la dernière version » ne sont pas sur la même si un apply
// est passé entre les deux
function versionDesSessions(cas: ResultatReclamation[], epinglee?: number): number | string | null {
  const vues = [...new Set(cas.flatMap(({ version }) => (version === undefined ? [] : [version])))].sort((a, b) => a - b);
  if (vues.length === 0) return epinglee ?? null;
  return vues.length === 1 ? (vues[0] as number) : vues.join(", ");
}

export async function evaluerReclamations({
  jeu,
  version,
  paralleles = 4,
  etiquette = `reclamations-${jeu}`,
  seulement,
  client = creerClient(),
  verrou,
  secret = process.env.MCP_KALYO_SHOP_SECRET,
  racine = DOSSIER_RESULTATS,
  surAvancement,
}: OptionsReclamations): Promise<ResultatReclamations> {
  const ids = lireIdentifiants(verrou);
  const duJeu = chargerReclamations(jeu);
  const inconnus = (seulement ?? []).filter((id) => !duJeu.some((cas) => cas.id === id));
  if (inconnus.length) throw new Error(`--seulement : ${inconnus.join(", ")} hors du jeu ${jeu}`);
  const tousLesCas = seulement ? duJeu.filter(({ id }) => seulement.includes(id)) : duJeu;

  // Une base des remboursements en mémoire, pour tout le passage : le banc
  // ne lit ni n’écrit celle de donnees/
  const contexte: Contexte = { remboursements: ouvrirRemboursements(":memory:") };
  const banc: Banc = { client, ids, version, secret, rangement: join(racine, etiquette), contexte };
  let faits = 0;
  const resultats = await enParallele(tousLesCas, paralleles, async (cas) => {
    const resultat = await instruireAuBanc(cas, banc);
    surAvancement?.(++faits, tousLesCas.length);
    return resultat;
  });
  const { indicateurs, mesures } = indicateursReclamations(resultats);
  return {
    type: "reclamations",
    etiquette,
    configuration: {
      jeu,
      agent: ids.agent,
      version: versionDesSessions(resultats, version),
      // En dollars, comme les coûts du résultat
      budgetSession: BUDGET_DOSSIER / 100,
      date: new Date().toISOString(),
      commit: commitCourant(),
    },
    cas: resultats,
    indicateurs,
    mesures,
  };
}

// L’en-tête d’un passage : le jeu, l’agent et sa version
export function enTeteDesReclamations(resultat: ResultatReclamations, { epinglee = false } = {}): string {
  const { jeu, agent, version, budgetSession } = resultat.configuration;
  const quelle = version === null ? "version inconnue" : `version ${version}${epinglee ? ", épinglée" : ", la dernière"}`;
  return `Jeu : ${jeu} (${resultat.cas.length} dossiers) · ${AGENT} (${agent}), ${quelle} · budget ${auCent(Number(budgetSession))} par session`;
}

const marque = (juste: boolean | undefined) => (juste ? "✓" : "✗");

// Une ligne par dossier : ✓ ou ✗, le verdict attendu et obtenu, le montant,
// les articles, le courrier, le correcteur (premier résultat → final, et le
// nombre d’évaluations), le coût et la durée ; puis ce qui s’est passé d’autre
export function ligneDuDossier(cas: ResultatReclamation): string {
  if (cas.erreur) return `✗ ${cas.id}  erreur : ${cas.erreur}${cas.session ? ` (${cas.session})` : ""}`;
  const montant = cas.attendu.montant === null ? "sans montant" : `${euros(cas.attendu.montant)} ${marque(cas.montantJuste)}`;
  const articles = cas.attendu.articles.length ? `art. ${cas.attendu.articles.join(", ")} ${marque(cas.articlesJustes)}` : "sans article";
  const { premier, final, resultats } = cas.correcteur;
  // Le premier résultat, puis le dernier quand l’agent a repris son travail
  const parcours = resultats.length > 1 ? `${resultatEnFrancais(premier ?? "")} → ${resultatEnFrancais(final ?? "")}` : resultatEnFrancais(premier ?? "");
  const correcteur = premier ? `${parcours} (${resultats.length})` : "aucune évaluation";
  const colonnes = [
    cas.id,
    cas.attendu.verdict.padEnd(14),
    (cas.obtenu?.verdict ?? "-").padEnd(14),
    montant.padEnd(14),
    articles.padEnd(12),
    `courrier ${marque(cas.courrierComplet)}`,
    correcteur.padEnd(36),
    enDollars(cas.cout).padStart(9),
    enSecondes(cas.duree).padStart(7),
  ];
  const autres = [
    // Ce que le correcteur reproche encore, quand la grille n’est pas satisfaite
    ...(final && final !== "satisfied" && cas.correcteur.explication ? [`correcteur : ${cas.correcteur.explication}`] : []),
    ...(cas.appelsRefuses.length ? [`refusés : ${cas.appelsRefuses.join(", ")}`] : []),
    ...(cas.auPlafond ? ["budget atteint"] : []),
    ...cas.erreursDeSession,
  ];
  return `${cas.conforme ? "✓" : "✗"} ${colonnes.join("  ")}${autres.length ? `  ${autres.join(" · ")}` : ""}`;
}

export const EN_TETE_DES_COLONNES = `  ${"dossier".padEnd(9)}  ${"attendu".padEnd(14)}  ${"obtenu".padEnd(14)}  ${"montant".padEnd(14)}  ${"articles".padEnd(12)}  ${"courrier".padEnd(10)}  ${"correcteur".padEnd(36)}  ${"coût".padStart(9)}  ${"durée".padStart(7)}`;

export function resumeDesReclamations(resultat: ResultatReclamations): string {
  const m = resultat.mesures;
  return [
    ...tableauDesIndicateurs(resultat),
    "",
    `Dossiers conformes (verdict, montant, articles, courrier et grille) : ${m.conformes} sur ${m.cas}`,
    `Montants justes : ${m.montantsJustes} sur ${m.montantsAttendus} · articles justes : ${m.articlesJustes} sur ${m.cas}`,
    `Correcteur : satisfait dès la première évaluation pour ${m.satisfaitsPremiereEvaluation} dossiers, ${(m.evaluationsMoyennes ?? 0).toFixed(1).replace(".", ",")} évaluations en moyenne`,
    `Appels refusés faute de conseiller : ${m.appelsRefuses}${m.plafondsAtteints ? ` · budgets atteints : ${m.plafondsAtteints}` : ""}${m.erreursDeSession ? ` · erreurs de session : ${m.erreursDeSession}` : ""}`,
    ...(m.erreurs ? [`Dossiers en erreur : ${m.erreurs}`] : []),
    `Coût : ${enDollars(m.cout ?? 0)} pour ${m.cas} sessions, soit ${enDollars(m.coutParCas ?? 0)} par dossier`,
    `Durée d’une session : ${enSecondes(m.dureeMoyenne ?? 0)} en moyenne, ${enSecondes(m.dureeMax ?? 0)} au plus`,
  ].join("\n");
}
