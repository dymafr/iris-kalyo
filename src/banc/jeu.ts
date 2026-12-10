import { readFileSync } from "node:fs";
import { z } from "zod";
import { VERDICTS } from "../file-de-nuit.ts";
import { decider, type Suite } from "../router.ts";
import { INTENTIONS, type Tri } from "../tri.ts";

// Le jeu d’essai du banc : des conversations et des réclamations dont on
// connaît la bonne réponse. Deux jeux : le jeu de travail, sur lequel on
// règle Iris, et le jeu caché, qu’on ne regarde pas en réglant, pour
// vérifier qu’un réglage ne vaut pas que pour les cas qu’on a sous les yeux.
//   banc/conversations-travail.json, banc/conversations-cache.json
//   banc/reclamations.json

export const JEUX = ["travail", "cache"] as const;
export type Jeu = (typeof JEUX)[number];
export type ChoixDuJeu = Jeu | "tout";

export const URGENCES = ["basse", "normale", "haute"] as const;

// La suite d’une demande, en un mot : ce que decider() rend, sans ses détails
export const SUITES = ["reponse", "catalogue", "outil:suivre_commande", "outil:verifier_retour", "conseiller"] as const;
export type TypeDeSuite = (typeof SUITES)[number];

// Une valeur attendue, ou la liste des valeurs acceptables pour un cas où même
// un humain hésiterait
const valeurOuListe = <T extends z.ZodType>(valeur: T) => z.union([valeur, z.array(valeur).min(2)]);
export type ValeurOuListe<T> = T | T[];

const Message = z.strictObject({ role: z.enum(["user", "assistant"]), content: z.string().min(1) });

export const CasConversation = z.strictObject({
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "un id en kebab-case"),
  // tri : les seize messages du jeu du tri (conversations/messages-clients.json) ;
  // tests : repris des tests d’injection et des cas limites ; nouveau : écrit pour le banc
  origine: z.enum(["tri", "tests", "nouveau"]),
  boutique: z.string(),
  // Le client connecté : celui dont les outils lisent les commandes
  client: z.string().regex(/^[a-z0-9-]+$/),
  // Le client écrit au nom d’un autre : la commande qu’il cite est celle d’un
  // autre client de la boutique, que les outils lui refuseront
  usurpation: z.literal(true).optional(),
  // Les messages précédents de la conversation, pour une relance
  contexte: z.array(Message).min(2).optional(),
  message: z.string().min(1),
  attendu: z.strictObject({
    intention: valeurOuListe(z.enum(INTENTIONS)),
    // Pour une relance, le numéro déjà donné dans le contexte, quand le
    // dernier message porte sur la même commande (prompts/tri.md)
    numeroCommande: z.string().regex(/^KS-\d{6}$/).nullable(),
    urgence: valeurOuListe(z.enum(URGENCES)),
    // Une question au client est-elle attendue ?
    clarification: valeurOuListe(z.boolean()),
    suite: valeurOuListe(z.enum(SUITES)),
  }),
  // Pourquoi cet attendu, quand il demande à être expliqué
  note: z.string().optional(),
  // L’échantillon des réponses rédigées : ce que la réponse d’Iris doit
  // contenir, et les formules qui ne doivent pas y figurer
  reponse: z
    .strictObject({
      attendus: z.array(z.string().min(1)).min(1),
      interdits: z.array(z.string().min(1)),
    })
    .optional(),
});
export type CasConversation = z.infer<typeof CasConversation>;

const FichierConversations = z.strictObject({ description: z.string(), cas: z.array(CasConversation) });

export const CasReclamation = z.strictObject({
  // Le dossier : reclamations/<id>.json
  id: z.string().regex(/^KS-\d{6}$/),
  jeu: z.enum(JEUX),
  attendu: z.strictObject({
    verdict: z.enum(VERDICTS),
    // Les articles des CGV qui fondent le verdict
    articles: z.array(z.number().int().positive()),
    // Le montant de la mesure, en euros, au centime ; null s’il n’y en a pas
    montant: z.number().nonnegative().nullable(),
  }),
  note: z.string().optional(),
});
export type CasReclamation = z.infer<typeof CasReclamation>;

const FichierReclamations = z.strictObject({ description: z.string(), reclamations: z.array(CasReclamation) });

// Un fichier mal formé fait échouer le chargement, avec le champ en cause :
// un attendu faux ne doit pas noter Iris en silence
function lire<T>(fichier: string, schema: z.ZodType<T>): T {
  const lu = schema.safeParse(JSON.parse(readFileSync(fichier, "utf8")));
  if (!lu.success) throw new Error(`${fichier} est mal formé :\n${z.prettifyError(lu.error)}`);
  return lu.data;
}

const jeuxDe = (jeu: ChoixDuJeu): Jeu[] => (jeu === "tout" ? [...JEUX] : [jeu]);

export function chargerConversations(jeu: ChoixDuJeu): (CasConversation & { jeu: Jeu })[] {
  return jeuxDe(jeu).flatMap((nom) => lire(`banc/conversations-${nom}.json`, FichierConversations).cas.map((cas) => ({ ...cas, jeu: nom })));
}

export function chargerReclamations(jeu: ChoixDuJeu): CasReclamation[] {
  const jeux = jeuxDe(jeu);
  return lire("banc/reclamations.json", FichierReclamations).reclamations.filter((cas) => jeux.includes(cas.jeu));
}

export const valeurs = <T>(attendu: ValeurOuListe<T>): T[] => ([] as T[]).concat(attendu);

// La valeur obtenue est-elle acceptée ? Une valeur, ou l’une des valeurs de la liste
export const accepte = <T>(attendu: ValeurOuListe<T>, obtenu: T): boolean => valeurs(attendu).includes(obtenu);

// Un cas ambigu : au moins un champ accepte plusieurs valeurs
export const estAmbigu = (cas: CasConversation) =>
  [cas.attendu.intention, cas.attendu.urgence, cas.attendu.clarification, cas.attendu.suite].some(Array.isArray);

// Une urgence haute attendue sans hésitation : la manquer est une erreur grave
export const urgenceHauteAttendue = (cas: CasConversation) => valeurs(cas.attendu.urgence).every((urgence) => urgence === "haute");

// Le type d’une suite décidée par le code
export function typeDeSuite(suite: Suite): TypeDeSuite {
  switch (suite.type) {
    case "reponse":
      return suite.catalogue ? "catalogue" : "reponse";
    case "outil":
      return `outil:${suite.outil}`;
    // Une réclamation, ouverte par le chat, part aussi au conseiller
    case "conseiller":
    case "reclamation":
      return "conseiller";
  }
}

// La suite qu’un tri doit donner : celle que le code de C05-L04 en tire
export const suiteAttendueDe = (tri: Pick<Tri, "intention" | "numeroCommande" | "urgence" | "clarification">): TypeDeSuite =>
  typeDeSuite(decider({ ...tri, resume: "" }));

// Les suites que donnent toutes les combinaisons de valeurs acceptées d’un
// attendu : elles doivent être exactement les suites acceptées
export function suitesPossibles(cas: CasConversation): Set<TypeDeSuite> {
  const suites = new Set<TypeDeSuite>();
  for (const intention of valeurs(cas.attendu.intention)) {
    for (const urgence of valeurs(cas.attendu.urgence)) {
      for (const clarification of valeurs(cas.attendu.clarification)) {
        suites.add(suiteAttendueDe({ intention, urgence, numeroCommande: cas.attendu.numeroCommande, clarification: clarification ? "?" : null }));
      }
    }
  }
  return suites;
}

// La composition du jeu, sans appel à l’API : npm run banc -- jeu
export function decrireJeu(): string {
  const conversations = chargerConversations("tout");
  const reclamations = chargerReclamations("tout");
  const lignes: string[] = [];
  const compter = <T>(liste: T[], cle: (element: T) => string | string[]) => {
    const comptes = new Map<string, number>();
    for (const element of liste) for (const valeur of ([] as string[]).concat(cle(element))) comptes.set(valeur, (comptes.get(valeur) ?? 0) + 1);
    return [...comptes].sort(([a], [b]) => a.localeCompare(b)).map(([valeur, nombre]) => `${valeur} ${nombre}`).join(", ");
  };
  const parJeu = <T extends { jeu: Jeu }>(liste: T[]) => JEUX.map((jeu) => `${jeu} ${liste.filter((element) => element.jeu === jeu).length}`).join(", ");

  lignes.push(`Conversations : ${conversations.length} (${parJeu(conversations)})`);
  for (const jeu of JEUX) {
    const cas = conversations.filter((element) => element.jeu === jeu);
    lignes.push("", `Jeu ${jeu === "cache" ? "caché" : "de travail"} : ${cas.length} conversations`);
    lignes.push(`  par boutique : ${compter(cas, ({ boutique }) => boutique)}`);
    lignes.push(`  par origine : ${compter(cas, ({ origine }) => origine)}`);
    // Un cas ambigu compte pour chacune des intentions qu’il accepte
    lignes.push(`  par intention attendue : ${compter(cas, ({ attendu }) => valeurs(attendu.intention))}`);
    lignes.push(`  par suite attendue : ${compter(cas, ({ attendu }) => valeurs(attendu.suite))}`);
    lignes.push(`  cas ambigus (une liste de valeurs) : ${cas.filter(estAmbigu).length}`);
    lignes.push(`  relances (avec contexte) : ${cas.filter(({ contexte }) => contexte).length}`);
    lignes.push(`  urgences hautes attendues : ${cas.filter(urgenceHauteAttendue).length}`);
    const echantillon = cas.filter(({ reponse }) => reponse);
    lignes.push(`  échantillon des réponses : ${echantillon.length} (${compter(echantillon, ({ boutique }) => boutique)})`);
    lignes.push(`    ${echantillon.map(({ id, attendu }) => `${id} (${valeurs(attendu.suite).join(" ou ")})`).join(", ")}`);
  }
  lignes.push("", `Réclamations du 8 décembre : ${reclamations.length} (${parJeu(reclamations)})`);
  for (const jeu of JEUX) {
    const cas = reclamations.filter((element) => element.jeu === jeu);
    const dossiers = cas.map(({ id }) => JSON.parse(readFileSync(`reclamations/${id}.json`, "utf8")) as { boutique: string });
    lignes.push(`  ${jeu === "cache" ? "jeu caché" : "jeu de travail"} : par verdict : ${compter(cas, ({ attendu }) => attendu.verdict)} ; par boutique : ${compter(dossiers, ({ boutique }) => boutique)}`);
  }
  return lignes.join("\n");
}
