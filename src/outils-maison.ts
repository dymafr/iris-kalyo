import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { backOffice, type Session } from "./back-office.ts";

// Deux outils maison qui font, dans ce code, le travail de deux outils
// d’Anthropic : lire la page de suivi du transporteur (web_fetch) et calculer le
// remboursement (code_execution). Ils s’exécutent ici, comme les outils d’Iris :
// la requête vers le transporteur part de ce serveur, et la règle de calcul est
// écrite dans ce fichier.
export function outilsMaison(session: Session) {
  const numero = z.string().regex(/^KS-[0-9]{6}$/);

  // La page de suivi : ce code la télécharge lui-même, à la seule adresse que
  // donne le back-office pour cette commande, et n’en rend que le texte. Claude
  // ne choisit jamais l’adresse.
  const lirePageSuivi = betaZodTool({
    name: "lire_page_suivi",
    description:
      "Lit la page de suivi du colis d’une commande du client, sur le site du transporteur, et en rend le texte : incidents de transport, réserves, historique du colis.",
    inputSchema: z.object({ numero_commande: numero }),
    strict: true,
    run: async ({ numero_commande }) => {
      const { lienSuivi } = (await backOffice.suivi(session, numero_commande)) as { lienSuivi?: string };
      if (!lienSuivi) return "Le transporteur n’a pas de page de suivi pour cette commande.";
      const reponse = await fetch(lienSuivi, { signal: AbortSignal.timeout(10_000) });
      if (!reponse.ok) return `La page de suivi ne répond pas (HTTP ${reponse.status}).`;
      return texteDeLaPage(await reponse.text());
    },
  });

  // Le remboursement : la règle de la boutique, écrite une fois pour toutes, sur
  // les montants du back-office. Claude ne donne que les articles abîmés.
  const calculerRemboursement = betaZodTool({
    name: "calculer_remboursement",
    description:
      "Calcule le remboursement des articles d’une commande arrivés abîmés : leur prix, et la part des frais de livraison qui leur revient, au prorata de leur prix dans le montant des articles, arrondie au centime.",
    inputSchema: z.object({
      numero_commande: numero,
      refs: z.array(z.string()).describe("Les références des articles abîmés, telles que les donne lire_commande"),
    }),
    strict: true,
    run: async ({ numero_commande, refs }) => {
      const commande = (await backOffice.commande(session, numero_commande)) as Commande;
      return JSON.stringify(rembourser(commande, refs), null, 2);
    },
  });

  return { lirePageSuivi, calculerRemboursement };
}

// Ce que le back-office donne d’une commande, pour le calcul
interface Commande {
  articles: { ref: string; prix: number; quantite: number }[];
  livraison: { prix: number };
}

// Le calcul, en centimes pour ne rien perdre aux arrondis
function rembourser({ articles, livraison }: Commande, refs: string[]) {
  const centimes = (euros: number) => Math.round(euros * 100);
  const montant = (liste: Commande["articles"]) =>
    liste.reduce((total, { prix, quantite }) => total + centimes(prix) * quantite, 0);
  const abimes = montant(articles.filter(({ ref }) => refs.includes(ref)));
  const partLivraison = Math.round((centimes(livraison.prix) * abimes) / montant(articles));
  return { articles: abimes / 100, partLivraison: partLivraison / 100, total: (abimes + partLivraison) / 100 };
}

// Le texte d’une page HTML simple : sans balises, une ligne par bloc
export function texteDeLaPage(html: string): string {
  return html
    .replace(/<(head|script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\/(p|h[1-6]|li|tr|div|section|header|footer)>|<br\s*\/?>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .split("\n")
    .map((ligne) => ligne.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}
