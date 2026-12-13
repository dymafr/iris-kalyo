import { prixDe } from "./cout.ts";

// Les réglages d’Iris, étape par étape : le modèle et l’effort du tri, le
// modèle et l’effort des réponses. Deux réglages complets ont un nom :
//   economique  celui d’Iris jusqu’ici : le tri sur Claude Haiku 5.5, les
//               réponses sur Claude Opus 5.5, tous deux en effort bas ;
//   qualite     la qualité sans compter, mesurée au banc (C20-L07) : le tri
//               sur Claude Opus 5.5 en effort élevé ; les réponses restent sur
//               Claude Opus 5.5 en effort bas, l’effort moyen n’y gagnant rien.
// IRIS_REGLAGE choisit l’un des deux (economique par défaut) ; chaque valeur
// se change ensuite seule : IRIS_MODELE_TRI, IRIS_EFFORT_TRI,
// IRIS_MODELE_REPONSE et IRIS_EFFORT (l’effort des réponses, depuis C13).
// Ces variables se lisent au chargement des modules : le banc les pose avant
// d’importer le code d’Iris.

// Les niveaux d’effort de l’API (output_config.effort), du plus bas au plus
// haut. Claude Haiku 5.5, Sonnet 5.5 et Opus 5.5 acceptent les cinq.
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export interface Reglage {
  modeleTri: string;
  effortTri: Effort;
  modeleReponse: string;
  effortReponse: Effort;
}

export const REGLAGES = {
  economique: { modeleTri: "claude-haiku-5-5", effortTri: "low", modeleReponse: "claude-opus-5-5", effortReponse: "low" },
  qualite: { modeleTri: "claude-opus-5-5", effortTri: "high", modeleReponse: "claude-opus-5-5", effortReponse: "low" },
} as const satisfies Record<string, Reglage>;
export type NomDeReglage = keyof typeof REGLAGES;

export function estUnEffort(valeur: string): valeur is Effort {
  return (EFFORTS as readonly string[]).includes(valeur);
}

// Le réglage choisi par les variables d’environnement : le réglage nommé, puis
// chaque valeur qui le change. Une valeur inconnue arrête le programme au
// chargement, avant tout appel : un modèle sans prix connu, un effort mal écrit.
export function reglageDe(env: NodeJS.ProcessEnv = process.env): Reglage {
  // Une variable vide compte comme absente (un .env rempli à moitié)
  const nom = env.IRIS_REGLAGE || "economique";
  if (!Object.hasOwn(REGLAGES, nom)) throw new Error(`IRIS_REGLAGE : ${Object.keys(REGLAGES).join(" ou ")}, pas « ${nom} »`);
  const base: Reglage = REGLAGES[nom as NomDeReglage];
  const effort = (variable: string, defaut: Effort): Effort => {
    const valeur = env[variable] || defaut;
    if (!estUnEffort(valeur)) throw new Error(`${variable} : ${EFFORTS.join(", ")}, pas « ${valeur} »`);
    return valeur;
  };
  const modele = (variable: string, defaut: string): string => {
    const valeur = env[variable] || defaut;
    prixDe(valeur); // lève une erreur si le prix du modèle est inconnu
    return valeur;
  };
  return {
    modeleTri: modele("IRIS_MODELE_TRI", base.modeleTri),
    effortTri: effort("IRIS_EFFORT_TRI", base.effortTri),
    modeleReponse: modele("IRIS_MODELE_REPONSE", base.modeleReponse),
    effortReponse: effort("IRIS_EFFORT", base.effortReponse),
  };
}

export const REGLAGE = reglageDe();

// La sortie maximale d’une requête : la réflexion y compte (documentation,
// Effort : « leave room for it »). En effort bas, le plafond de chaque étape
// suffit. Au-dessus, le modèle réfléchit davantage : 16 000 jetons laissent la
// marge, pour qu’une réflexion longue ne coupe pas le texte (stop_reason
// « max_tokens »). Un plafond ne se paie pas : seuls les jetons écrits comptent.
export const maxTokensPour = (effort: Effort, bas: number): number => (effort === "low" ? bas : 16_000);
