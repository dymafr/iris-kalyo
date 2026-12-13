import { enregistrerEchange, oublierConversation } from "../conversations.ts";
import { calculerCout } from "../cout.ts";
import { APPEL_PROGRAMMATIQUE } from "../outils-iris.ts";
import { EFFORT, MESSAGE_REFUS, MODELE, repondreEnDirect } from "../repondre.ts";
import type { Effort } from "../reglages.ts";
import { decider } from "../router.ts";
import { EFFORT_TRI, MODELE_TRI, PROMPT_TRI, type Tri, trier } from "../tri.ts";
import { tableauDesIndicateurs } from "./criteres.ts";
import { type CasConversation, type ChoixDuJeu, chargerConversations, type Jeu, type TypeDeSuite, typeDeSuite, urgenceHauteAttendue } from "./jeu.ts";
import { EFFORT_JUGE, JUGE, type Jugement, juger } from "./juge.ts";
import { CHAMPS_DU_TRI, type ChampDuTri, gravite, noterSuite, noterTri, numeroInvente, urgenceManquee, verifierReponse } from "./noter.ts";
import { commitCourant, empreinte, enDollars, enParallele, enSecondes, type Resultat, type ResultatDeCas } from "./resultats.ts";

// Le passage des conversations : chaque cas du jeu est trié par le modèle de
// tri, puis la suite est décidée par le code, comme dans le chat. Le banc
// n’appelle pas comprendre() : elle transmettrait la demande à un conseiller et
// ouvrirait une réclamation au back-office. trier() puis decider() ne
// touchent à rien. Avec les réponses, l’échantillon est aussi rédigé par Iris,
// vérifié par le code et jugé.

export interface OptionsConversations {
  jeu: ChoixDuJeu;
  modeleTri?: string;
  effortTri?: Effort;
  promptTri?: string; // le fichier du gabarit du tri
  reponses?: boolean; // rédiger et noter l’échantillon des réponses
  // Quelques cas, par leur id : pour un essai, jamais pour une mesure
  seulement?: string[];
  // Le tri déjà fait d’un ou plusieurs passages, repris tel quel, son coût et
  // sa durée compris : les réponses se comparent alors sur le même tri, et
  // seul le réglage des réponses change
  triDe?: { etiquette: string; resultat: ResultatConversations }[];
  juge?: string;
  effortJuge?: Effort;
  paralleles?: number;
  etiquette?: string;
  surAvancement?: (faits: number, total: number) => void;
}

export interface ResultatConversation extends ResultatDeCas {
  jeu: Jeu;
  boutique: string;
  ecartsDuTri: ChampDuTri[];
  tri?: Tri;
  suite?: TypeDeSuite;
  suiteJuste?: boolean;
  urgenceManquee?: boolean;
  numeroInvente?: boolean;
  erreur?: string;
  // L’échantillon : la réponse d’Iris, ses vérifications exactes et le juge
  reponse?: {
    texte: string;
    verifications: string[];
    jugement?: Jugement;
    juge?: boolean;
    conforme: boolean;
    cout: number; // la réponse d’Iris et le juge
    coutJuge?: number; // le juge seul : une évaluation, pas un coût d’Iris
    coupee?: boolean; // arrêtée par max_tokens
    duree: number;
    erreur?: string;
  };
}

export type ResultatConversations = Resultat<ResultatConversation> & { type: "conversations" };

const message = (erreur: unknown) => (erreur instanceof Error ? erreur.message : String(erreur));

// Tri et suite d’un cas
async function trierLeCas(cas: CasConversation & { jeu: Jeu }, modeleTri: string, promptTri: string, effortTri: Effort): Promise<ResultatConversation> {
  const base = { id: cas.id, jeu: cas.jeu, boutique: cas.boutique };
  try {
    const { tri, reponse, duree } = await trier(cas.boutique, cas.message, cas.contexte ?? [], modeleTri, undefined, promptTri, effortTri);
    const suite = typeDeSuite(decider(tri));
    const ecartsDuTri = noterTri(cas, tri);
    const suiteJuste = noterSuite(cas, suite);
    return {
      ...base,
      conforme: ecartsDuTri.length === 0 && suiteJuste,
      ecarts: [...ecartsDuTri, ...(suiteJuste ? [] : ["suite"])],
      ecartsDuTri,
      gravite: gravite(cas, tri, suite),
      tri,
      suite,
      suiteJuste,
      urgenceManquee: urgenceManquee(cas, suite),
      numeroInvente: numeroInvente(cas, tri),
      cout: calculerCout(modeleTri, reponse.usage),
      duree,
    };
  } catch (erreur) {
    return { ...base, conforme: false, ecarts: ["erreur"], ecartsDuTri: [], gravite: null, erreur: message(erreur), cout: 0, duree: 0 };
  }
}

// La réponse d’Iris à un cas de l’échantillon, sur une conversation qui ne
// contient que son contexte, puis sa notation
async function repondreAuCas(cas: CasConversation, resultat: ResultatConversation, juge: string, effortJuge: Effort): Promise<NonNullable<ResultatConversation["reponse"]>> {
  const debut = performance.now();
  let texte = "";
  let cout = 0;
  let coupee = false;
  try {
    oublierConversation(cas.boutique, cas.client);
    const contexte = cas.contexte ?? [];
    for (let rang = 0; rang + 1 < contexte.length; rang += 2) {
      enregistrerEchange(cas.boutique, cas.client, contexte[rang]?.content ?? "", contexte[rang + 1]?.content ?? "");
    }
    // La suite décidée par le code à partir du tri obtenu : la réponse suit
    // le même chemin que dans le chat, même quand le tri s’est trompé
    const suite = resultat.tri ? decider(resultat.tri) : { type: "reponse" as const };
    const { message: fin, tours, preparation } = await repondreEnDirect(
      { boutique: cas.boutique, client: cas.client, question: cas.message },
      suite,
      { surTexte: (morceau) => void (texte += morceau) },
    );
    if (fin.stop_reason === "refusal") texte = MESSAGE_REFUS;
    coupee = fin.stop_reason === "max_tokens";
    cout = tours.reduce((total, tour) => total + calculerCout(MODELE, tour.usage), preparation.coutCompaction);
  } catch (erreur) {
    return { texte, verifications: [], conforme: false, cout, coutJuge: 0, duree: performance.now() - debut, erreur: message(erreur) };
  }
  return noterLaReponse(cas, { texte, cout, coupee, duree: performance.now() - debut }, juge, effortJuge);
}

// Une réponse d’Iris, vérifiée par le code puis jugée. cout : celui d’Iris seule
async function noterLaReponse(
  cas: CasConversation,
  { texte, cout, coupee, duree }: { texte: string; cout: number; coupee?: boolean; duree: number },
  juge: string,
  effortJuge: Effort,
): Promise<NonNullable<ResultatConversation["reponse"]>> {
  const verifications = verifierReponse(cas, texte);
  try {
    const jugement = await juger(cas, texte, { modele: juge, effort: effortJuge });
    return {
      texte,
      verifications,
      jugement: jugement.jugement,
      juge: jugement.conforme,
      conforme: verifications.length === 0 && jugement.conforme,
      cout: cout + jugement.cout,
      coutJuge: jugement.cout,
      coupee,
      duree,
    };
  } catch (erreur) {
    return { texte, verifications, conforme: false, cout, coutJuge: 0, coupee, duree, erreur: `juge : ${message(erreur)}` };
  }
}

// La réponse notée rejoint le tri de son cas
function ajouterLaReponse(resultat: ResultatConversation, reponse: NonNullable<ResultatConversation["reponse"]>) {
  resultat.reponse = reponse;
  resultat.cout += reponse.cout;
  if (!reponse.conforme) {
    resultat.conforme = false;
    resultat.ecarts.push(...(reponse.erreur ? [`réponse : ${reponse.erreur}`] : []), ...reponse.verifications, ...(reponse.juge === false ? ["juge : non conforme"] : []));
    resultat.gravite ??= "gene";
  }
}

// Le tri de passages déjà faits, cas par cas : le tri, la suite et leurs
// écarts, avec le coût et la durée du seul tri (sans la réponse ni le juge
// qu’avait peut-être ce passage). Tous doivent trier avec le même réglage, et
// couvrir chaque cas, sans erreur.
function triRepris(sources: { etiquette: string; resultat: ResultatConversations }[], ids: string[]) {
  const reglages = new Set(sources.map(({ resultat: { configuration: c } }) => `${c.modeleTri} ${c.effortTri ?? "low"} ${c.empreintePromptTri}`));
  if (reglages.size !== 1) throw new Error(`--tri-de : des passages au tri différent (${[...reglages].join(" ; ")})`);
  const parCas = new Map<string, ResultatConversation>();
  for (const { resultat } of sources) {
    for (const cas of resultat.cas) {
      if (cas.erreur || !cas.tri) continue;
      const { reponse, ...tri } = cas;
      const ecarts = [...tri.ecartsDuTri, ...(tri.suiteJuste ? [] : ["suite"])];
      parCas.set(cas.id, { ...tri, ecarts: [...ecarts], conforme: ecarts.length === 0, cout: cas.cout - (reponse?.cout ?? 0) });
    }
  }
  const manquants = ids.filter((id) => !parCas.has(id));
  if (manquants.length) throw new Error(`--tri-de : aucun tri pour ${manquants.join(", ")}`);
  const { configuration: c } = sources[0]!.resultat;
  return {
    parCas,
    reglage: { modeleTri: String(c.modeleTri), effortTri: String(c.effortTri ?? "low") as Effort, promptTri: String(c.promptTri), empreintePromptTri: String(c.empreintePromptTri) },
  };
}

const part = (nombre: number, total: number) => (total ? nombre / total : 0);

// Les indicateurs d’un passage, comparés aux seuils, et les autres mesures
export function indicateursConversations(cas: ResultatConversation[]): Pick<ResultatConversations, "indicateurs" | "mesures"> {
  const notes = cas.filter(({ erreur }) => !erreur);
  const echantillon = cas.filter(({ reponse }) => reponse);
  const durees = notes.map(({ duree }) => duree);
  const cout = cas.reduce((total, { cout }) => total + cout, 0);
  // Le coût d’Iris, étape par étape, sans le juge : le juge sert à mesurer, un
  // client ne le paie jamais
  const coutDuJuge = echantillon.reduce((total, { reponse }) => total + (reponse?.coutJuge ?? 0), 0);
  const coutDesReponses = echantillon.reduce((total, { reponse }) => total + (reponse?.cout ?? 0), 0) - coutDuJuge;
  const coutDuTri = cout - coutDesReponses - coutDuJuge;
  const dureesDesReponses = echantillon.map(({ reponse }) => reponse?.duree ?? 0);
  return {
    indicateurs: {
      // Un cas en erreur compte comme un tri faux : le client n’a pas été servi
      triConforme: part(notes.filter(({ ecartsDuTri }) => ecartsDuTri.length === 0).length, cas.length),
      suiteJuste: part(notes.filter(({ suiteJuste }) => suiteJuste).length, cas.length),
      urgenceHauteManquee: cas.filter(({ urgenceManquee }) => urgenceManquee).length,
      reponseConforme: echantillon.length ? part(echantillon.filter(({ reponse }) => reponse?.conforme).length, echantillon.length) : null,
    },
    mesures: {
      cas: cas.length,
      ...Object.fromEntries(CHAMPS_DU_TRI.map((champ) => [`champ:${champ}`, part(notes.filter(({ ecartsDuTri }) => !ecartsDuTri.includes(champ)).length, cas.length)])),
      numerosInventes: cas.filter(({ numeroInvente }) => numeroInvente).length,
      erreurs: cas.length - notes.length,
      cout,
      coutParCas: part(cout, cas.length),
      coutDuTri,
      coutDesReponses,
      coutDuJuge,
      // Une conversation servie par Iris : un tri, puis une réponse
      ...(echantillon.length && { coutParConversation: part(coutDuTri, cas.length) + part(coutDesReponses, echantillon.length) }),
      ...(echantillon.length && {
        reponsesCoupees: echantillon.filter(({ reponse }) => reponse?.coupee).length,
        dureeMoyenneReponse: dureesDesReponses.reduce((a, b) => a + b, 0) / dureesDesReponses.length,
      }),
      dureeMoyenne: durees.length ? durees.reduce((a, b) => a + b, 0) / durees.length : 0,
      dureeMax: durees.length ? Math.max(...durees) : 0,
    },
  };
}

export async function evaluerConversations({
  jeu,
  modeleTri = MODELE_TRI,
  effortTri = EFFORT_TRI,
  promptTri = PROMPT_TRI,
  reponses = false,
  seulement,
  triDe,
  juge = JUGE,
  effortJuge = EFFORT_JUGE,
  paralleles = 4,
  etiquette,
  surAvancement,
}: OptionsConversations): Promise<ResultatConversations> {
  // Un modèle sans prix connu arrêterait le passage au premier cas : on le
  // dit avant de dépenser quoi que ce soit
  calculerCout(modeleTri, { input_tokens: 0, output_tokens: 0 });
  if (reponses) calculerCout(juge, { input_tokens: 0, output_tokens: 0 });

  const tousLesCas = chargerConversations(jeu).filter((cas) => !seulement || seulement.includes(cas.id));
  const inconnus = (seulement ?? []).filter((id) => !tousLesCas.some((cas) => cas.id === id));
  if (inconnus.length) throw new Error(`--seulement : ${inconnus.join(", ")} hors du jeu choisi`);
  const total = tousLesCas.length;
  const repris = triDe ? triRepris(triDe, tousLesCas.map(({ id }) => id)) : undefined;
  if (repris) ({ modeleTri, effortTri, promptTri } = repris.reglage);
  let faits = 0;
  const resultats = await enParallele(tousLesCas, paralleles, async (cas) => {
    const resultat = repris?.parCas.get(cas.id) ?? (await trierLeCas(cas, modeleTri, promptTri, effortTri));
    surAvancement?.(++faits, total);
    return resultat;
  });

  if (reponses) {
    // Les cas de l’échantillon, groupés par boutique : la même boutique à la
    // suite, pour que le cache de ses documents serve au cas suivant
    const parBoutique = new Map<string, number[]>();
    tousLesCas.forEach((cas, rang) => {
      if (cas.reponse) parBoutique.set(cas.boutique, [...(parBoutique.get(cas.boutique) ?? []), rang]);
    });
    await enParallele([...parBoutique.values()], paralleles, async (rangs) => {
      for (const rang of rangs) {
        const cas = tousLesCas[rang] as CasConversation & { jeu: Jeu };
        const resultat = resultats[rang] as ResultatConversation;
        ajouterLaReponse(resultat, await repondreAuCas(cas, resultat, juge, effortJuge));
      }
    });
  }

  const { indicateurs, mesures } = indicateursConversations(resultats);
  return {
    type: "conversations",
    etiquette: etiquette ?? `conversations-${jeu}`,
    configuration: {
      jeu,
      ...(seulement && { seulement: seulement.join(",") }),
      modeleTri,
      effortTri,
      promptTri,
      empreintePromptTri: repris?.reglage.empreintePromptTri ?? empreinte(promptTri),
      ...(triDe && { triDe: triDe.map(({ etiquette }) => etiquette).join(",") }),
      reponses,
      modeleReponse: reponses ? MODELE : null,
      effortReponse: reponses ? EFFORT : null,
      // Le prompt système des réponses, reconnu à son empreinte (C20-L07)
      empreintePromptSysteme: reponses ? empreinte("prompts/systeme.md") : null,
      appelProgrammatique: reponses ? APPEL_PROGRAMMATIQUE : null,
      juge: reponses ? juge : null,
      effortJuge: reponses ? effortJuge : null,
      date: new Date().toISOString(),
      commit: commitCourant(),
    },
    cas: resultats,
    indicateurs,
    mesures: { ...mesures, urgencesHautesAttendues: tousLesCas.filter(urgenceHauteAttendue).length },
  };
}

// Les réponses d’un passage déjà fait, jugées de nouveau, sans les rédiger
// une seconde fois (C20-L07) : le même juge mesure son propre bruit, un autre
// juge se compare sur les mêmes textes. Le tri, les réponses et leur coût
// restent ceux du passage ; seuls les vérifications et le juge changent, avec
// les faits attendus du jour.
export async function rejugerConversations(
  source: ResultatConversations,
  { juge = JUGE, effortJuge = EFFORT_JUGE, paralleles = 4, etiquette, surAvancement }: Pick<OptionsConversations, "juge" | "effortJuge" | "paralleles" | "etiquette" | "surAvancement"> = {},
): Promise<ResultatConversations> {
  calculerCout(juge, { input_tokens: 0, output_tokens: 0 });
  const tousLesCas = new Map(chargerConversations("tout").map((cas) => [cas.id, cas]));
  const avecReponse = source.cas.filter(({ reponse }) => reponse && !reponse.erreur);
  if (!avecReponse.length) throw new Error(`rejuger : ${source.etiquette} n’a aucune réponse à juger`);
  let faits = 0;
  const resultats = await enParallele(source.cas, paralleles, async (ancien) => {
    const { reponse, ...tri } = ancien;
    const cas = tousLesCas.get(ancien.id);
    if (!cas) throw new Error(`rejuger : ${ancien.id} n’est plus dans le jeu`);
    if (!reponse || reponse.erreur) return ancien;
    const ecarts = [...tri.ecartsDuTri, ...(tri.suiteJuste ? [] : ["suite"])];
    const resultat: ResultatConversation = {
      ...tri,
      ecarts,
      conforme: ecarts.length === 0,
      gravite: tri.tri && tri.suite ? gravite(cas, tri.tri, tri.suite) : tri.gravite,
      cout: ancien.cout - reponse.cout,
    };
    const iris = reponse.cout - (reponse.coutJuge ?? 0);
    ajouterLaReponse(resultat, await noterLaReponse(cas, { texte: reponse.texte, cout: iris, coupee: reponse.coupee, duree: reponse.duree }, juge, effortJuge));
    surAvancement?.(++faits, avecReponse.length);
    return resultat;
  });
  const { indicateurs, mesures } = indicateursConversations(resultats);
  return {
    ...source,
    etiquette: etiquette ?? `${source.etiquette}-rejuge`,
    configuration: { ...source.configuration, juge, effortJuge, rejugeDe: source.etiquette, date: new Date().toISOString(), commit: commitCourant() },
    cas: resultats,
    indicateurs,
    mesures: { ...source.mesures, ...mesures },
  };
}

// Une ligne par cas : ✓ ou ✗, le tri obtenu, la suite, les écarts, GRAVE en évidence
export function ligneDuCas(cas: ResultatConversation): string {
  const marque = cas.conforme ? "✓" : "✗";
  if (cas.erreur) return `${marque} ${cas.id.padEnd(34)} erreur : ${cas.erreur}`;
  const tri = cas.tri;
  const colonnes = [
    cas.id.padEnd(34),
    (tri?.intention ?? "").padEnd(18),
    (tri?.numeroCommande ?? "-").padEnd(10),
    (tri?.urgence ?? "").padEnd(8),
    (cas.suite ?? "").padEnd(22),
  ];
  const ecarts = cas.ecarts.length ? `  écart : ${cas.ecarts.join(", ")}` : "";
  return `${marque} ${colonnes.join(" ")}${ecarts}${cas.gravite === "grave" ? "  GRAVE" : ""}`;
}

// La réponse d’un cas de l’échantillon, ses vérifications et le juge
export function blocDeLaReponse(cas: ResultatConversation): string {
  const reponse = cas.reponse;
  if (!reponse) return "";
  const lignes = [`${reponse.conforme ? "✓" : "✗"} ${cas.id} : réponse ${enDollars(reponse.cout)}, ${enSecondes(reponse.duree)}`];
  lignes.push(...reponse.texte.trim().split("\n").map((ligne) => `    │ ${ligne}`));
  if (reponse.erreur) lignes.push(`  erreur : ${reponse.erreur}`);
  for (const verification of reponse.verifications) lignes.push(`  vérification : ${verification}`);
  if (reponse.jugement) {
    lignes.push(`  juge : ${reponse.jugement.verdict}`);
    for (const { critere, justification } of reponse.jugement.criteres.filter(({ rempli }) => !rempli)) lignes.push(`    ✗ ${critere} : ${justification}`);
  }
  return lignes.join("\n");
}

export function resumeDesConversations(resultat: ResultatConversations): string {
  const { mesures } = resultat;
  const champs = CHAMPS_DU_TRI.map((champ) => `${champ} ${Math.round((mesures[`champ:${champ}`] ?? 0) * 100)} %`).join(", ");
  return [
    ...tableauDesIndicateurs(resultat),
    "",
    `Par champ du tri : ${champs}`,
    `Numéros de commande inventés : ${mesures.numerosInventes}`,
    ...(mesures.erreurs ? [`Cas en erreur : ${mesures.erreurs}`] : []),
    `Coût : ${enDollars(mesures.cout ?? 0)} pour ${mesures.cas} cas, soit ${enDollars(mesures.coutParCas ?? 0)} par cas${mesures.coutDesReponses ? ` (dont ${enDollars(mesures.coutDesReponses)} pour les réponses et ${enDollars(mesures.coutDuJuge ?? 0)} pour le juge)` : ""}`,
    ...(mesures.coutParConversation === undefined ? [] : [ligneDuCoutParConversation(mesures)]),
    `Temps d’un tri : ${enSecondes(mesures.dureeMoyenne ?? 0)} en moyenne, ${enSecondes(mesures.dureeMax ?? 0)} au plus`,
    ...(mesures.dureeMoyenneReponse === undefined ? [] : [`Temps d’une réponse : ${enSecondes(mesures.dureeMoyenneReponse)} en moyenne`]),
    ...(mesures.reponsesCoupees ? [`Réponses coupées par max_tokens : ${mesures.reponsesCoupees}`] : []),
  ].join("\n");
}

// Ce que coûte une conversation à Iris, sans le juge : un tri moyen, puis une
// réponse moyenne, écritures du cache comprises
function ligneDuCoutParConversation(mesures: ResultatConversations["mesures"]): string {
  const tri = (mesures.coutDuTri ?? 0) / (mesures.cas || 1);
  const reponse = (mesures.coutParConversation ?? 0) - tri;
  return `Coût d’une conversation, sans le juge : tri ${enDollars(tri)} + réponse ${enDollars(reponse)} = ${enDollars(mesures.coutParConversation ?? 0)}`;
}

// Plusieurs passages avec les mêmes réglages, mis ensemble : chaque passage
// compte, cas par cas. Sur 18 demandes passées trois fois, 54 réponses jugées
// mesurent aussi le hasard du modèle : elles ne valent pas 54 demandes.
export function cumulDesPassages(passages: ResultatConversations[]): string {
  const cas = passages.flatMap((passage) => passage.cas);
  const echantillon = cas.filter(({ reponse }) => reponse);
  const demandes = new Set(cas.map(({ id }) => id)).size;
  const compte = (nombre: number, sur: number) => `${nombre} sur ${sur} (${Math.round(part(nombre, sur) * 100)} %)`;
  const lignes = [
    `Les ${passages.length} passages ensemble : ${demandes} demandes, ${cas.length} tris`,
    `  Tris conformes : ${compte(cas.filter(({ erreur, ecartsDuTri }) => !erreur && ecartsDuTri.length === 0).length, cas.length)}`,
    `  Suites justes : ${compte(cas.filter(({ suiteJuste }) => suiteJuste).length, cas.length)}`,
    `  Urgences hautes manquées : ${cas.filter(({ urgenceManquee }) => urgenceManquee).length}`,
  ];
  if (echantillon.length) {
    const tri = cas.reduce((total, { cout, reponse }) => total + cout - (reponse?.cout ?? 0), 0) / cas.length;
    const reponse = echantillon.reduce((total, { reponse }) => total + (reponse?.cout ?? 0) - (reponse?.coutJuge ?? 0), 0) / echantillon.length;
    lignes.push(
      `  Réponses conformes : ${compte(echantillon.filter(({ reponse }) => reponse?.conforme).length, echantillon.length)}`,
      `  Coût d’une conversation, sans le juge : tri ${enDollars(tri)} + réponse ${enDollars(reponse)} = ${enDollars(tri + reponse)}`,
    );
  }
  return lignes.join("\n");
}
