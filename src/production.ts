import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { WorkspaceRateLimit } from "@anthropic-ai/sdk/resources/organization/workspaces/rate-limits";
import { lireIdentifiants } from "./agent-gere.ts";
import { verdictDeLaBarriere } from "./banc/barriere.ts";
import { REGLAGE, type Reglage } from "./reglages.ts";
import type { ResultatConversations } from "./banc/conversations.ts";
import { commitCourant } from "./banc/resultats.ts";
import { chargerBoutique, listerBoutiques, verifierBoutique } from "./boutiques.ts";
import { lireProfils, type Profils } from "./profils.ts";
import { MODELE } from "./repondre.ts";
import { MODELE_TRI } from "./tri.ts";

// La liste de contrôle d’une mise en production, en deux temps, sans rien
// dépenser (des fichiers, l’environnement, des lectures de l’API) :
//   npm run production -- avant      sur le poste, avant de déployer : le code,
//                                    la barrière du banc, les limites de l’espace
//   npm run production -- en-ligne   dans le conteneur d’Iris, une fois déployé :
//                                    sa clé, son espace, ses ressources
// Ce que l’API ne lit pas se vérifie à la main dans la Console. Rien de secret
// ne s’affiche : ni clé, ni valeur de l’environnement.

export type Etat = "ok" | "à corriger" | "à la main";

export interface Point {
  libelle: string;
  etat: Etat;
  detail: string;
}

const ok = (libelle: string, detail: string): Point => ({ libelle, etat: "ok", detail });
const aCorriger = (libelle: string, detail: string): Point => ({ libelle, etat: "à corriger", detail });
const aLaMain = (libelle: string, detail: string): Point => ({ libelle, etat: "à la main", detail });
const dollars = (montant: number) => `${montant.toFixed(2).replace(".", ",")} $`;

// Chaque boutique passe son schéma, ses documents et ses outils (npm run
// boutique -- verifier), avec les plafonds du chat et d’une réclamation
export function controlerBoutiques(racine = "."): Point[] {
  return listerBoutiques(racine).map((slug) => {
    const erreurs = verifierBoutique(slug, racine);
    if (erreurs.length) return aCorriger(`Boutique ${slug}`, erreurs.join(" ; "));
    const { nom, plafonds } = chargerBoutique(slug, racine);
    // Les plafonds que le serveur applique : le schéma les borne déjà
    return ok(`Boutique ${nom}`, `${plafonds.messagesParMinute} messages par minute, ${plafonds.longueurMessage} caractères ; réclamation plafonnée à ${dollars(plafonds.budgetReclamation)}`);
  });
}

// Le back-office ouvre les réclamations sur la version de l’agent écrite dans
// claude-lock.json, pas sur « la dernière »
export function controlerVersion(verrou = "claude-lock.json"): Point {
  const libelle = "Agent des réclamations épinglé";
  if (!existsSync(verrou)) return aCorriger(libelle, `${verrou} absent : lancez npm run agent:appliquer, puis copiez-le avec le projet`);
  try {
    const { agent, version } = lireIdentifiants(verrou);
    return version ? ok(libelle, `${agent}, version ${version}`) : aCorriger(libelle, `${agent} : aucune version dans ${verrou}`);
  } catch (erreur) {
    return aCorriger(libelle, (erreur as Error).message);
  }
}

// Le traitement de nuit : chaque exécution plafonnée (deployments/nuit.md > budget)
export function controlerNuit(fichier = "deployments/nuit.md"): Point {
  const libelle = "Traitement de nuit plafonné";
  if (!existsSync(fichier)) return aCorriger(libelle, `${fichier} absent`);
  const plafond = readFileSync(fichier, "utf8").match(/^budget:\s*\n(?:\s+.*\n)*?\s+max_list_cost:\s*\{\s*amount:\s*"(\d+)"/m);
  return plafond ? ok(libelle, `${dollars(Number(plafond[1]) / 100)} par exécution, au prix public`) : aCorriger(libelle, `aucun budget dans ${fichier}`);
}

// Une clé d’API, jamais une clé Admin : celle-ci gère l’organisation, elle n’a
// rien à faire sur un serveur qui répond aux clients
export function controlerCles(env: NodeJS.ProcessEnv = process.env): Point[] {
  const admin = Object.entries(env).filter(([nom, valeur]) => nom === "ANTHROPIC_ADMIN_KEY" || valeur?.startsWith("sk-ant-admin")).map(([nom]) => nom);
  const points = [admin.length ? aCorriger("Aucune clé Admin", `présente dans ${admin.join(", ")}`) : ok("Aucune clé Admin", "aucune dans l’environnement")];
  const identite = env.ANTHROPIC_API_KEY ? "clé d’API (ANTHROPIC_API_KEY)" : env.ANTHROPIC_FEDERATION_RULE_ID ? "identité fédérée" : null;
  points.push(identite ? ok("Identifiant d’Iris", identite) : aCorriger("Identifiant d’Iris", "ni clé d’API ni identité fédérée"));
  return points;
}

// La barrière du banc, franchie sur le commit à déployer et avec le tri qui
// sera déployé : son dernier passage sur le poste (npm run banc -- barriere,
// avec le même IRIS_REGLAGE). Avant C20-L07, l’effort du tri était toujours bas.
export function controlerBarriere(dossier = "banc/resultats", commit = commitCourant(), reglage: Pick<Reglage, "modeleTri" | "effortTri"> = REGLAGE): Point {
  const libelle = "Barrière du banc franchie";
  const fichiers = existsSync(dossier) ? readdirSync(dossier).filter((nom) => nom.endsWith("-barriere.json")).sort() : [];
  const dernier = fichiers.at(-1);
  if (!dernier) return aCorriger(libelle, "aucun passage : npm run banc -- barriere");
  const resultat = JSON.parse(readFileSync(join(dossier, dernier), "utf8")) as ResultatConversations;
  const { franchie } = verdictDeLaBarriere(resultat);
  const mesure = resultat.configuration.commit;
  if (!franchie) return aCorriger(libelle, `${dernier} : barrière refusée`);
  if (commit && mesure !== commit) return aCorriger(libelle, `${dernier} mesure ${mesure ?? "un commit inconnu"}, pas ${commit}`);
  const { modeleTri, effortTri = "low" } = resultat.configuration as { modeleTri?: string; effortTri?: string };
  if (modeleTri !== reglage.modeleTri || effortTri !== reglage.effortTri) {
    return aCorriger(libelle, `${dernier} trie avec ${modeleTri} en effort ${effortTri}, pas ${reglage.modeleTri} en effort ${reglage.effortTri}`);
  }
  return ok(libelle, `${dernier}, commit ${mesure}`);
}

// L’espace de travail où la clé envoie Iris : une lecture de la liste des
// modèles, gratuite, renvoie son ID dans l’en-tête anthropic-workspace-id
export async function controlerEspace(client: Anthropic, attendu: string | undefined): Promise<Point> {
  const libelle = "Espace de travail de la clé";
  let response: Response;
  try {
    ({ response } = await client.models.list({ limit: 1 }).withResponse());
  } catch (erreur) {
    return aCorriger(libelle, erreur instanceof Anthropic.APIError ? `l’API refuse la clé (${erreur.status})` : "aucun identifiant pour appeler l’API");
  }
  const espace = response.headers.get("anthropic-workspace-id");
  if (!attendu) return aCorriger(libelle, `${espace ?? "inconnu"} : IRIS_ESPACE_ATTENDU manque, rien à comparer`);
  return espace === attendu ? ok(libelle, espace) : aCorriger(libelle, `${espace ?? "inconnu"}, attendu ${attendu}`);
}

// Les documents téléversés et les profils des boutiques que le chat enverrait
// avec leur ID : chacun doit exister là où mène la clé. Un fichier ne vaut que
// dans l’espace qui l’a reçu ; un ID venu d’un autre espace ferait échouer la
// requête. Sans eux, le chat envoie les documents en entier, sans profil
export async function controlerRessources(client: Anthropic, { fichiers = "fichiers.local.json", profils = lireProfils() }: { fichiers?: string; profils?: Profils } = {}): Promise<Point[]> {
  const ids: Record<string, string>[] = existsSync(fichiers) ? Object.values(JSON.parse(readFileSync(fichiers, "utf8"))) : [];
  const documents = ids.flatMap((parFichier) => Object.values(parFichier));
  const introuvables = async (liste: string[], lire: (id: string) => Promise<unknown>) => {
    const manquants = [];
    for (const id of liste) {
      try {
        await lire(id);
      } catch (erreur) {
        if (erreur instanceof Anthropic.NotFoundError) manquants.push(id);
        else throw erreur;
      }
    }
    return manquants;
  };
  const points: Point[] = [];
  const docs = "Documents téléversés";
  if (!documents.length) points.push(ok(docs, "aucun : les documents partent en entier dans chaque requête"));
  else {
    const manquants = await introuvables(documents, (id) => client.files.retrieveMetadata(id));
    points.push(manquants.length ? aCorriger(docs, `${manquants.length} sur ${documents.length} absents de l’espace de la clé : npm run televerser avec cette clé`) : ok(docs, `${documents.length}, tous dans l’espace de la clé`));
  }
  const idsProfils = Object.values(profils);
  const prof = "Profils des boutiques";
  if (!idsProfils.length) points.push(aCorriger(prof, "aucun : npm run profils -- creer, avec la clé de production"));
  else {
    const manquants = await introuvables(idsProfils, (id) => client.userProfiles.retrieve(id));
    points.push(manquants.length ? aCorriger(prof, `${manquants.length} sur ${idsProfils.length} introuvables avec cette clé`) : ok(prof, `${idsProfils.length} profil(s), tous lus avec la clé`));
  }
  return points;
}

// Les modèles d’Iris : celui du tri et celui des réponses, une seule fois
// quand c’est le même (IRIS_REGLAGE=qualite : Claude Opus 5.5 aux deux)
export const MODELES_IRIS = [...new Set([MODELE_TRI, MODELE])];

// Les limites de débit de l’espace de production, par l’API Rate Limits (clé
// Admin, sur le poste) : chaque modèle d’Iris doit avoir sa limite propre à
// l’espace. Sans elle, l’espace hérite de celles de l’organisation, et un
// emballement d’Iris prendrait le débit de tous les autres espaces
export async function controlerDebits(admin: Anthropic, espace: string, modeles = MODELES_IRIS): Promise<Point[]> {
  const { name } = await admin.organization.workspaces.retrieve(espace);
  const groupes: WorkspaceRateLimit[] = [];
  for await (const groupe of admin.organization.workspaces.rateLimits.list(espace, { group_type: "model_group", include_inherited: true })) groupes.push(groupe);
  return modeles.map((modele) => {
    const libelle = `Débit de ${modele} dans ${name}`;
    const groupe = groupes.find(({ models }) => models?.includes(modele));
    const propres = groupe?.limits.filter(({ source }) => source.type === "workspace") ?? [];
    if (!propres.length) return aCorriger(libelle, "aucune limite propre à l’espace : il hérite de celles de l’organisation");
    return ok(libelle, propres.map(({ type, value }) => `${type} ${value.toLocaleString("fr-FR")}`).join(", "));
  });
}

// Ce que l’API ne lit pas, pour une organisation de la Console : à la main.
// L’API Spend Limits est réservée à Claude Enterprise
export const DEPENSE_A_LA_MAIN = aLaMain("Limite de dépense de l’espace", "Console, Limites de dépenses : limite mensuelle et notification par e-mail");
export const CLE_A_LA_MAIN = aLaMain("Clé de compte de service", "Console, Clés API : la clé appartient au compte de service de l’espace, pas à une personne");
