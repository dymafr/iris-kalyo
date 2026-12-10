import { z } from "zod";
import { trouverCommande } from "../kalyo-shop/base.ts";
import { euros, preparerAvoir } from "./avoir.ts";
import type { Dossier } from "./reclamations.ts";
import { ouvrirRemboursements, type Remboursements } from "./remboursements.ts";

// Les outils personnalisés d’Iris Réclamations : déclarés sur l’agent
// (agents/iris-reclamations.md), ils ne tournent pas chez Anthropic mais ici,
// dans le serveur qui suit la session. La session demande l’appel
// (agent.custom_tool_use) ; on lance l’outil, puis on rend son résultat
// (user.custom_tool_result). Chaque outil reçoit le dossier de la session :
// la boutique, le client et la commande viennent de lui, jamais de l’agent.

// Un appel d’outil personnalisé, tel que la session le demande
export interface AppelPersonnalise {
  id: string;
  nom: string;
  entree: Record<string, unknown>;
}

// Ce qu’on rend à l’agent : un texte, et s’il dit une erreur (is_error)
export interface Resultat {
  contenu: string;
  erreur: boolean;
}

// Une erreur à rendre à l’agent pour qu’il corrige son appel
export class ErreurOutil extends Error {}

// calculer_remboursement : le montant exact d’un remboursement, au centime,
// depuis le back-office. Les frais de livraison payés se remboursent au
// prorata du prix des articles remboursés : tous, si tous les articles le sont
export const CALCULER_REMBOURSEMENT = "calculer_remboursement";
const EntreeRemboursement = z.object({
  articles: z.array(z.string(), { error: "une liste de références attendue" }).min(1, "au moins une référence"),
  frais_de_livraison: z.boolean({ error: "vrai ou faux attendu" }),
  motif: z.string({ error: "une phrase attendue" }).min(1, "une phrase attendue"),
});

const centimes = (montant: number) => Math.round(montant * 100);

export function calculerRemboursement(dossier: Dossier, entree: unknown) {
  const lu = EntreeRemboursement.safeParse(entree);
  if (!lu.success) throw new ErreurOutil(lu.error.issues.map(({ path, message }) => `${path.join(".") || "entrée"} : ${message}`).join(" ; "));
  const { frais_de_livraison: avecLivraison, motif } = lu.data;
  // Une référence citée deux fois ne se rembourse qu’une fois
  const articles = [...new Set(lu.data.articles)];
  const commande = trouverCommande(dossier.boutique, dossier.client, dossier.commande);
  if (!commande) throw new ErreurOutil(`Commande ${dossier.commande} introuvable dans le back-office`);
  // Les articles accordés, au prix payé : preparerAvoir refuse une référence
  // qui n’est pas dans la commande
  let avoir;
  try {
    avoir = preparerAvoir(dossier, articles, motif);
  } catch (erreur) {
    throw new ErreurOutil(erreur instanceof Error ? erreur.message : String(erreur));
  }
  const prixDe = (ref: string) => commande.articles.find((article) => article.ref === ref);
  const rembourses = articles.reduce((total, ref) => total + centimes(prixDe(ref)?.prix ?? 0) * (prixDe(ref)?.quantite ?? 0), 0);
  const tousArticles = commande.articles.reduce((total, article) => total + centimes(article.prix) * article.quantite, 0);
  const livraison = avecLivraison ? Math.round((centimes(commande.livraison.prix) * rembourses) / tousArticles) : 0;
  return { commande: commande.numero, lignes: avoir.lignes, livraison, fraisPayes: centimes(commande.livraison.prix), total: rembourses + livraison, motif };
}

// Le résultat en texte, tel que l’agent le lit et le cite
function texteRemboursement(calcul: ReturnType<typeof calculerRemboursement>): string {
  return [
    `Remboursement calculé par le back-office, commande ${calcul.commande} (${calcul.motif}) :`,
    ...calcul.lignes.map(({ ref, article, prixUnitaire, quantite, total }) => `- ${ref}, ${article} : ${quantite} × ${prixUnitaire} = ${total}`),
    calcul.fraisPayes === 0
      ? "- Frais de livraison : aucun, la livraison était offerte"
      : `- Frais de livraison : ${euros(calcul.livraison / 100)}${calcul.livraison ? ` (part des articles remboursés sur ${euros(calcul.fraisPayes / 100)} payés)` : " (non remboursés)"}`,
    `Total à rembourser : ${euros(calcul.total / 100)}`,
  ].join("\n");
}

// rembourser : enregistre dans le back-office le remboursement que l’agent
// propose. Sa politique (always_ask) le fait attendre l’accord du conseiller :
// il ne tourne qu’une fois accordé. Le montant se recalcule ici, avec les
// mêmes règles que calculer_remboursement : rien ne vient de l’agent
export const REMBOURSER = "rembourser";

// Ce qui reste nécessaire à un outil : la base des remboursements
export interface Contexte {
  remboursements: Remboursements;
}
let parDefaut: Contexte | undefined;
const contexteParDefaut = () => (parDefaut ??= { remboursements: ouvrirRemboursements() });

function rembourser(dossier: Dossier, entree: unknown, appel: string, contexte: () => Contexte): string {
  const { remboursements } = contexte();
  const calcul = calculerRemboursement(dossier, entree);
  // Un dossier n’a qu’un remboursement : la base refuse le second
  const enregistre = remboursements.enregistrer({
    dossier: dossier.id,
    commande: calcul.commande,
    montant: calcul.total,
    articles: calcul.lignes.map(({ ref }) => ref),
    frais_de_livraison: calcul.livraison > 0,
    motif: calcul.motif,
    appel,
  });
  // Le même appel relancé (son résultat n’était pas parti) rend le même
  // résultat ; un second appel est refusé
  const existant = remboursements.lire(dossier.id);
  if (!enregistre && existant?.appel !== appel) throw new ErreurOutil(dejaRembourse(dossier, remboursements));
  const montant = existant?.montant ?? calcul.total;
  return `Remboursement de ${euros(montant / 100)} accordé par le conseiller et enregistré dans le back-office, commande ${calcul.commande}. La boutique l’exécute par le moyen de paiement de la commande.`;
}

const dejaRembourse = (dossier: Dossier, remboursements: Remboursements) => {
  const deja = remboursements.lire(dossier.id);
  return `Le remboursement de ce dossier est déjà enregistré${deja ? ` (${euros(deja.montant / 100)}, le ${deja.enregistre_le})` : ""} : il ne se demande qu’une fois.`;
};

// Les outils personnalisés, par nom : chacun rend son texte ou lève une
// ErreurOutil
const OUTILS: Record<string, (dossier: Dossier, entree: unknown, appel: string, contexte: () => Contexte) => string> = {
  [CALCULER_REMBOURSEMENT]: (dossier, entree) => texteRemboursement(calculerRemboursement(dossier, entree)),
  [REMBOURSER]: rembourser,
};

// Lance l’outil d’un appel. Une erreur part en résultat is_error : l’agent la
// lit, et corrige son appel ou conclut sans
// La base des remboursements ne s’ouvre que si l’outil en a besoin
export async function executerOutil(
  dossier: Dossier,
  { id = "", nom, entree }: Pick<AppelPersonnalise, "nom" | "entree"> & { id?: string },
  contexte?: Contexte,
): Promise<Resultat> {
  const outil = OUTILS[nom];
  if (!outil) return { contenu: `Outil inconnu : ${nom}`, erreur: true };
  try {
    return { contenu: outil(dossier, entree, id, () => contexte ?? contexteParDefaut()), erreur: false };
  } catch (erreur) {
    if (erreur instanceof ErreurOutil) return { contenu: erreur.message, erreur: true };
    // Une panne de notre côté : l’agent ne peut rien y corriger
    return { contenu: `Le back-office n’a pas pu exécuter ${nom} : signale-le au conseiller.`, erreur: true };
  }
}

// Un appel qui attend l’accord du conseiller, mais qu’on refuse sans le lui
// poser : un second remboursement, ou une entrée que l’outil ne pourrait pas
// exécuter. Rend la raison, que l’agent lira
export function refusDOffice(dossier: Dossier, { nom, entree }: Pick<AppelPersonnalise, "nom" | "entree">, contexte?: Contexte): string | undefined {
  if (nom !== REMBOURSER) return undefined;
  const { remboursements } = contexte ?? contexteParDefaut();
  if (remboursements.lire(dossier.id)) return dejaRembourse(dossier, remboursements);
  try {
    calculerRemboursement(dossier, entree);
  } catch (erreur) {
    if (erreur instanceof ErreurOutil) return erreur.message;
    throw erreur;
  }
  return undefined;
}

// Ce que le conseiller voit d’un remboursement à valider : le calcul du
// back-office, pas les chiffres de l’agent
export function apercuRemboursement(dossier: Dossier, entree: unknown): string | undefined {
  try {
    return texteRemboursement(calculerRemboursement(dossier, entree));
  } catch {
    return undefined;
  }
}
