import { z } from "zod";
import { trouverCommande } from "../kalyo-shop/base.ts";
import { euros, preparerAvoir } from "./avoir.ts";
import type { Dossier } from "./reclamations.ts";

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

// Les outils personnalisés, par nom : chacun rend son texte ou lève une
// ErreurOutil
const OUTILS: Record<string, (dossier: Dossier, entree: unknown) => string> = {
  [CALCULER_REMBOURSEMENT]: (dossier, entree) => texteRemboursement(calculerRemboursement(dossier, entree)),
};

// Lance l’outil d’un appel. Une erreur part en résultat is_error : l’agent la
// lit, et corrige son appel ou conclut sans
export async function executerOutil(dossier: Dossier, { nom, entree }: Pick<AppelPersonnalise, "nom" | "entree">): Promise<Resultat> {
  const outil = OUTILS[nom];
  if (!outil) return { contenu: `Outil inconnu : ${nom}`, erreur: true };
  try {
    return { contenu: outil(dossier, entree), erreur: false };
  } catch (erreur) {
    if (erreur instanceof ErreurOutil) return { contenu: erreur.message, erreur: true };
    // Une panne de notre côté : l’agent ne peut rien y corriger
    return { contenu: "Le back-office n’a pas pu calculer ce remboursement : signale-le au conseiller.", erreur: true };
  }
}
