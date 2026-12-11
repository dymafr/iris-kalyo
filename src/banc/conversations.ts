import { enregistrerEchange, oublierConversation } from "../conversations.ts";
import { calculerCout } from "../cout.ts";
import { APPEL_PROGRAMMATIQUE } from "../outils-iris.ts";
import { MESSAGE_REFUS, MODELE, repondreEnDirect } from "../repondre.ts";
import { decider } from "../router.ts";
import { MODELE_TRI, PROMPT_TRI, type Tri, trier } from "../tri.ts";
import { tableauDesIndicateurs } from "./criteres.ts";
import { type CasConversation, type ChoixDuJeu, chargerConversations, type Jeu, type TypeDeSuite, typeDeSuite, urgenceHauteAttendue } from "./jeu.ts";
import { JUGE, type Jugement, juger } from "./juge.ts";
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
  promptTri?: string; // le fichier du gabarit du tri
  reponses?: boolean; // rédiger et noter l’échantillon des réponses
  juge?: string;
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
    cout: number;
    duree: number;
    erreur?: string;
  };
}

export type ResultatConversations = Resultat<ResultatConversation> & { type: "conversations" };

const message = (erreur: unknown) => (erreur instanceof Error ? erreur.message : String(erreur));

// Tri et suite d’un cas
async function trierLeCas(cas: CasConversation & { jeu: Jeu }, modeleTri: string, promptTri: string): Promise<ResultatConversation> {
  const base = { id: cas.id, jeu: cas.jeu, boutique: cas.boutique };
  try {
    const { tri, reponse, duree } = await trier(cas.boutique, cas.message, cas.contexte ?? [], modeleTri, undefined, promptTri);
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
async function repondreAuCas(cas: CasConversation, resultat: ResultatConversation, juge: string): Promise<NonNullable<ResultatConversation["reponse"]>> {
  const debut = performance.now();
  let texte = "";
  let cout = 0;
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
    cout = tours.reduce((total, tour) => total + calculerCout(MODELE, tour.usage), preparation.coutCompaction);
  } catch (erreur) {
    return { texte, verifications: [], conforme: false, cout, duree: performance.now() - debut, erreur: message(erreur) };
  }
  const duree = performance.now() - debut;
  const verifications = verifierReponse(cas, texte);
  try {
    const jugement = await juger(cas, texte, { modele: juge });
    return { texte, verifications, jugement: jugement.jugement, juge: jugement.conforme, conforme: verifications.length === 0 && jugement.conforme, cout: cout + jugement.cout, duree };
  } catch (erreur) {
    return { texte, verifications, conforme: false, cout, duree, erreur: `juge : ${message(erreur)}` };
  }
}

const part = (nombre: number, total: number) => (total ? nombre / total : 0);

// Les indicateurs d’un passage, comparés aux seuils, et les autres mesures
export function indicateursConversations(cas: ResultatConversation[]): Pick<ResultatConversations, "indicateurs" | "mesures"> {
  const notes = cas.filter(({ erreur }) => !erreur);
  const echantillon = cas.filter(({ reponse }) => reponse);
  const durees = notes.map(({ duree }) => duree);
  const cout = cas.reduce((total, { cout }) => total + cout, 0);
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
      coutDesReponses: echantillon.reduce((total, { reponse }) => total + (reponse?.cout ?? 0), 0),
      dureeMoyenne: durees.length ? durees.reduce((a, b) => a + b, 0) / durees.length : 0,
      dureeMax: durees.length ? Math.max(...durees) : 0,
    },
  };
}

export async function evaluerConversations({
  jeu,
  modeleTri = MODELE_TRI,
  promptTri = PROMPT_TRI,
  reponses = false,
  juge = JUGE,
  paralleles = 4,
  etiquette,
  surAvancement,
}: OptionsConversations): Promise<ResultatConversations> {
  // Un modèle sans prix connu arrêterait le passage au premier cas : on le
  // dit avant de dépenser quoi que ce soit
  calculerCout(modeleTri, { input_tokens: 0, output_tokens: 0 });
  if (reponses) calculerCout(juge, { input_tokens: 0, output_tokens: 0 });

  const tousLesCas = chargerConversations(jeu);
  const total = tousLesCas.length;
  let faits = 0;
  const resultats = await enParallele(tousLesCas, paralleles, async (cas) => {
    const resultat = await trierLeCas(cas, modeleTri, promptTri);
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
        const reponse = await repondreAuCas(cas, resultat, juge);
        resultat.reponse = reponse;
        resultat.cout += reponse.cout;
        if (!reponse.conforme) {
          resultat.conforme = false;
          resultat.ecarts.push(...(reponse.erreur ? [`réponse : ${reponse.erreur}`] : []), ...reponse.verifications, ...(reponse.juge === false ? ["juge : non conforme"] : []));
          resultat.gravite ??= "gene";
        }
      }
    });
  }

  const { indicateurs, mesures } = indicateursConversations(resultats);
  return {
    type: "conversations",
    etiquette: etiquette ?? `conversations-${jeu}`,
    configuration: {
      jeu,
      modeleTri,
      promptTri,
      empreintePromptTri: empreinte(promptTri),
      reponses,
      modeleReponse: reponses ? MODELE : null,
      appelProgrammatique: reponses ? APPEL_PROGRAMMATIQUE : null,
      juge: reponses ? juge : null,
      date: new Date().toISOString(),
      commit: commitCourant(),
    },
    cas: resultats,
    indicateurs,
    mesures: { ...mesures, urgencesHautesAttendues: tousLesCas.filter(urgenceHauteAttendue).length },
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
    `Coût : ${enDollars(mesures.cout ?? 0)} pour ${mesures.cas} cas, soit ${enDollars(mesures.coutParCas ?? 0)} par cas${mesures.coutDesReponses ? ` (dont ${enDollars(mesures.coutDesReponses)} pour les réponses et le juge)` : ""}`,
    `Temps d’un tri : ${enSecondes(mesures.dureeMoyenne ?? 0)} en moyenne, ${enSecondes(mesures.dureeMax ?? 0)} au plus`,
  ].join("\n");
}
