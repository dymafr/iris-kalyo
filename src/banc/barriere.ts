import { appendFileSync } from "node:fs";
import { decrireMesure, decrireSeuil, type Indicateur, LIBELLES, respecte } from "./criteres.ts";
import { evaluerConversations, type ResultatConversations } from "./conversations.ts";
import type { ChoixDuJeu } from "./jeu.ts";
import { DOSSIER_RESULTATS, ecrireResultat, enDollars, enSecondes } from "./resultats.ts";

// La barrière qualité de l’intégration continue : le passage des
// conversations, tri et suite seulement (sans les réponses, bien plus
// chères), comparé aux planchers. Elle refuse la modification, code de
// sortie 1, si un plancher n’est pas tenu, si une erreur grave apparaît (une
// urgence haute manquée, un numéro de commande inventé) ou si un cas n’a pas
// pu être mesuré : une erreur de l’API ou de l’identité ne laisse rien passer
// sans mesure.
//
// Le jeu de travail seul : soixante-dix cas, environ 1,5 cent le passage. Le
// jeu caché ne sert qu’à confirmer un changement retenu ; lu à chaque
// modification, on finirait par régler Iris sur lui. Il se lance à la main :
// npm run banc -- conversations --jeu cache.

// Les seuils de criteres.ts sont l’objectif : on le poursuit, le résumé dit
// s’il est atteint. Les planchers bloquent une régression : la mesure du
// prompt retenu, moins le bruit du modèle. Seuls eux décident.
//
// La référence : le passage « clarification » de C18-L04, le prompt retenu,
// sur le jeu de travail (banc/resultats/2026-12-10T21-59-clarification.json)
const REFERENCE = { cas: 70, trisConformes: 62, suitesJustes: 66 };
// Le bruit : deux passages identiques (bruit-1 et bruit-2, mêmes réglages)
// font basculer 2 cas l’un par rapport à l’autre
const BRUIT = 2;

export const PLANCHERS = {
  triConforme: (REFERENCE.trisConformes - BRUIT) / REFERENCE.cas,
  suiteJuste: (REFERENCE.suitesJustes - BRUIT) / REFERENCE.cas,
  // Une erreur grave : aucune, quel que soit le bruit
  urgenceHauteManquee: 0,
} satisfies Partial<Record<Indicateur, number>>;

export interface OptionsBarriere {
  jeu?: ChoixDuJeu;
  paralleles?: number;
  etiquette?: string;
  dossier?: string; // où écrire le résultat
  resume?: string; // le fichier du résumé de l’étape ($GITHUB_STEP_SUMMARY)
  afficher?: (texte: string) => void;
  surAvancement?: (faits: number, total: number) => void;
}

export interface Controle {
  libelle: string;
  mesure: string;
  plancher: string;
  tenu: boolean; // le plancher : lui seul décide
  objectif: string;
  atteint: boolean;
}

export interface Verdict {
  franchie: boolean;
  controles: Controle[];
}

// Chaque indicateur mesuré contre son plancher et son objectif, puis les
// erreurs qui n’ont pas d’indicateur : un numéro inventé, un cas en erreur
export function verdictDeLaBarriere(resultat: ResultatConversations): Verdict {
  const controles: Controle[] = (Object.entries(PLANCHERS) as [Indicateur, number][]).flatMap(([indicateur, plancher]) => {
    const valeur = resultat.indicateurs[indicateur];
    if (valeur == null) return [];
    return [
      {
        libelle: LIBELLES[indicateur],
        mesure: decrireMesure(indicateur, valeur),
        plancher: decrireSeuil(indicateur, plancher),
        tenu: respecte(indicateur, valeur, plancher),
        objectif: decrireSeuil(indicateur),
        atteint: respecte(indicateur, valeur),
      },
    ];
  });
  const { numerosInventes = 0, erreurs = 0 } = resultat.mesures;
  controles.push(
    { libelle: "Numéros de commande inventés", mesure: String(numerosInventes), plancher: "aucun", tenu: numerosInventes === 0, objectif: "aucun", atteint: numerosInventes === 0 },
    { libelle: "Cas en erreur", mesure: String(erreurs), plancher: "aucun", tenu: erreurs === 0, objectif: "aucun", atteint: erreurs === 0 },
  );
  return { franchie: controles.every(({ tenu }) => tenu), controles };
}

// Le résumé en Markdown, pour la page du job (ou l’écran) : le verdict, le
// tableau des contrôles, les cas qui échouent, le coût et la configuration
export function resumeDeLaBarriere(resultat: ResultatConversations, verdict: Verdict, chemin?: string): string {
  const { configuration, mesures } = resultat;
  const lignes = [
    `## Banc d’essai : barrière ${verdict.franchie ? "franchie" : "refusée"}`,
    "",
    `Jeu : ${configuration.jeu} (${mesures.cas} conversations) · tri : \`${configuration.modeleTri}\` en effort ${configuration.effortTri ?? "low"}, \`${configuration.promptTri}\` (${configuration.empreintePromptTri})${configuration.commit ? ` · commit ${configuration.commit}` : ""}`,
    "",
    "Le plancher bloque une régression ; l’objectif se poursuit.",
    "",
    "| | Contrôle | Mesure | Plancher | Objectif |",
    "| --- | --- | ---: | --- | --- |",
    ...verdict.controles.map(
      ({ tenu, libelle, mesure, plancher, objectif, atteint }) => `| ${tenu ? "✓" : "✗"} | ${libelle} | ${mesure} | ${plancher} | ${objectif}${atteint ? "" : " (pas atteint)"} |`,
    ),
  ];

  const nonConformes = resultat.cas.filter(({ conforme }) => !conforme);
  if (nonConformes.length) {
    lignes.push("", "Cas non conformes :", "");
    for (const cas of nonConformes) {
      const detail = cas.erreur ? `erreur : ${cas.erreur}` : cas.ecarts.join(", ");
      lignes.push(`- \`${cas.id}\` : ${detail}${cas.gravite === "grave" ? " **(grave)**" : ""}`);
    }
  }

  lignes.push(
    "",
    `Coût : ${enDollars(mesures.cout ?? 0)} pour ${mesures.cas} cas · temps d’un tri : ${enSecondes(mesures.dureeMoyenne ?? 0)} en moyenne, ${enSecondes(mesures.dureeMax ?? 0)} au plus`,
  );
  if (chemin) lignes.push("", `Résultat : \`${chemin}\``);
  return `${lignes.join("\n")}\n`;
}

// Le passage, le verdict, le résumé et le résultat : rend le code de sortie
export async function passerLaBarriere({
  jeu = "travail",
  paralleles = 4,
  etiquette = "barriere",
  dossier = DOSSIER_RESULTATS,
  resume = process.env.GITHUB_STEP_SUMMARY,
  afficher = console.log,
  surAvancement,
}: OptionsBarriere = {}): Promise<0 | 1> {
  let resultat: ResultatConversations;
  try {
    resultat = await evaluerConversations({ jeu, paralleles, etiquette, surAvancement });
  } catch (erreur) {
    // Le passage n’a pas pu se faire : rien n’est mesuré, rien ne passe
    const message = `## Banc d’essai : barrière refusée\n\nLe passage n’a pas pu se faire : ${erreur instanceof Error ? erreur.message : String(erreur)}\n`;
    if (resume) appendFileSync(resume, message);
    afficher(message);
    return 1;
  }
  const verdict = verdictDeLaBarriere(resultat);
  const chemin = ecrireResultat(resultat, dossier);
  const texte = resumeDeLaBarriere(resultat, verdict, chemin);
  if (resume) {
    // On ajoute au résumé de l’étape, sans l’écraser
    appendFileSync(resume, texte);
    afficher(`Barrière ${verdict.franchie ? "franchie" : "refusée"} : le résumé est sur la page du job.\nRésultat : ${chemin}`);
  } else {
    afficher(texte);
  }
  return verdict.franchie ? 0 : 1;
}
