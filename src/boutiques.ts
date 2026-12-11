import { existsSync, readdirSync, readFileSync } from "node:fs";
import { z } from "zod";

// La configuration complète d’une boutique, dans boutiques/<slug>.json. Une
// boutique de plus, c’est un fichier de plus et son dossier : aucune ligne de
// code. Le schéma est strict : un champ inconnu, ou mal écrit, est refusé au
// chargement, au lieu d’être ignoré sans bruit.

// Les outils qu’Iris peut proposer au modèle : ceux du back-office (par le
// code ou par le serveur MCP) et ceux d’Anthropic
export const OUTILS_BACK_OFFICE = ["lister_commandes", "lire_commande", "suivre_commande", "verifier_retour"] as const;
export const OUTILS_ANTHROPIC = ["web_search", "web_fetch", "code_execution"] as const;
export const OUTILS_CONNUS = [...OUTILS_BACK_OFFICE, ...OUTILS_ANTHROPIC] as const;
export type NomOutil = (typeof OUTILS_CONNUS)[number];

// Les documents de chaque boutique, dans boutiques/<slug>/. Leurs noms sont
// fixes : les agents les lisent par leur nom (cgv.md monté dans la session
// d’Iris Réclamations, cgv.md et grille.md dans la file de nuit)
export const DOCUMENTS_REQUIS = ["cgv.md", "grille.md", "politique-de-retour.pdf"] as const;

const texte = z.string().trim().min(1);

export const schemaBoutique = z.strictObject({
  // Ce que lit le prompt système (prompts/systeme.md)
  nom: texte,
  activite: texte,
  ton: texte,
  tutoiement: z.boolean(),
  livraison: texte,
  retours: texte,
  horsPerimetre: z.array(texte).min(1),
  // Des échanges modèles : un message de client et la réponse attendue d’Iris
  exemples: z.array(z.strictObject({ client: texte, iris: texte })).min(1),
  // Les outils proposés au modèle pour cette boutique ; un outil absent de la
  // liste n’est jamais proposé
  outils: z.array(z.enum(OUTILS_CONNUS)).min(1).refine((outils) => new Set(outils).size === outils.length, "un outil est listé deux fois"),
  plafonds: z.strictObject({
    // Messages d’un même client, sur une minute glissante
    messagesParMinute: z.int().min(1).max(60),
    // Longueur d’un message, en caractères (au plus LONGUEUR_MAX_MESSAGE)
    longueurMessage: z.int().min(100).max(2000),
    // Plafond d’une session d’Iris Réclamations, en dollars, au prix public
    budgetReclamation: z.number().positive().max(10).multipleOf(0.01),
    // Dépense attendue de la boutique sur un mois, en dollars
    depenseMensuelle: z.number().positive().multipleOf(0.01),
  }),
  courrier: z.strictObject({
    // Le modèle de la boutique dans la Skill du courrier client
    // (skills/courrier-client/modeles/), avec sa section des mentions
    // obligatoires
    modele: z.string().regex(/^[a-z0-9-]+\.md$/, "un nom de fichier .md, sans dossier"),
  }),
  // Ce que Kalyo refacture à la boutique (src/facture.ts) : le coût chez
  // Anthropic, plus une marge en pourcentage, plus un forfait mensuel en
  // dollars ; à partir du mois où elle est cliente
  facturation: z.strictObject({
    debut: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "un mois AAAA-MM"),
    marge: z.int().min(0).max(100),
    forfait: z.number().min(0).multipleOf(0.01),
  }),
});

export type Boutique = z.infer<typeof schemaBoutique>;

// Les slugs des boutiques, tirés des fichiers de configuration de boutiques/
// (chaque boutique a aussi un dossier, pour ses documents)
export function listerBoutiques(racine = "."): string[] {
  return readdirSync(`${racine}/boutiques`)
    .filter((fichier) => fichier.endsWith(".json"))
    .map((fichier) => fichier.replace(".json", ""))
    .sort();
}

// La configuration d’une boutique, validée par le schéma
export function chargerBoutique(slug: string, racine = "."): Boutique {
  const slugs = listerBoutiques(racine);
  if (!slugs.includes(slug)) {
    throw new Error(`Boutique inconnue : ${slug}. Boutiques disponibles : ${slugs.join(", ")}`);
  }
  const lecture = schemaBoutique.safeParse(JSON.parse(readFileSync(`${racine}/boutiques/${slug}.json`, "utf8")));
  if (!lecture.success) throw new Error(`boutiques/${slug}.json : ${decrireErreurs(lecture.error).join(" ; ")}`);
  return lecture.data;
}

// Les erreurs de Zod, une par champ : « plafonds.messagesParMinute : … »
function decrireErreurs(erreur: z.ZodError): string[] {
  return erreur.issues.map((probleme) => `${probleme.path.join(".") || "(fichier)"} : ${probleme.message}`);
}

// Tout ce qui manque à une boutique : le schéma, puis ses documents et le
// modèle de son courrier sur le disque, puis sa place dans le back-office.
// Une liste vide : la boutique est prête
export function verifierBoutique(slug: string, racine = "."): string[] {
  let boutique: Boutique;
  try {
    const brut: unknown = JSON.parse(readFileSync(`${racine}/boutiques/${slug}.json`, "utf8"));
    const lecture = schemaBoutique.safeParse(brut);
    if (!lecture.success) return decrireErreurs(lecture.error);
    boutique = lecture.data;
  } catch (erreur) {
    return [`boutiques/${slug}.json illisible : ${(erreur as Error).message}`];
  }
  const manques: string[] = [];
  for (const document of DOCUMENTS_REQUIS) {
    if (!existsSync(`${racine}/boutiques/${slug}/${document}`)) manques.push(`document absent : boutiques/${slug}/${document}`);
  }
  // La Skill du courrier cherche le modèle sous l’identifiant de la boutique :
  // un seul chemin, celui-là
  if (boutique.courrier.modele !== `${slug}.md`) manques.push(`modèle de courrier : ${boutique.courrier.modele}, la Skill attend ${slug}.md`);
  const modele = `${racine}/skills/courrier-client/modeles/${boutique.courrier.modele}`;
  if (!existsSync(modele)) manques.push(`modèle de courrier absent : skills/courrier-client/modeles/${boutique.courrier.modele}`);
  else if (!readFileSync(modele, "utf8").includes("## Mentions obligatoires")) manques.push(`modèle de courrier sans « ## Mentions obligatoires » : ${boutique.courrier.modele}`);
  if (!existsSync(`${racine}/kalyo-shop/base/${slug}.json`)) manques.push(`absente du back-office : kalyo-shop/base/${slug}.json`);
  return manques;
}

// Les outils d’une boutique, parmi ceux qu’on lui propose
export function outilsPermis<T extends { name: string }>(boutique: Boutique, outils: readonly T[]): T[] {
  return outils.filter((outil) => (boutique.outils as readonly string[]).includes(outil.name));
}

// Le plafond d’une session de réclamation de la boutique, en cents, comme
// l’attend ouvrirSession (src/agent-gere.ts)
export const budgetDeReclamation = (boutique: Boutique) => Math.round(boutique.plafonds.budgetReclamation * 100);
