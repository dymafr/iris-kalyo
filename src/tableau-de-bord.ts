import type { Boutique } from "./boutiques.ts";
import type { LigneCout } from "./couts.ts";
import { type Consommation, enCents, facturer, fenetreDuMois, rangerSessions } from "./facture.ts";
import type { Nuits } from "./nuits-du-mois.ts";

// Le tableau de bord du mois, boutique par boutique : ce que le chat et les
// réclamations ont coûté, et la dépense du mois contre celle que la boutique
// attend (boutiques/<slug>.json > plafonds.depenseMensuelle). Des fonctions
// pures : le back-office (écran Tableau de bord) et npm run alertes les
// appellent sur la consommation du mois (src/consommation.ts) et ses nuits
// (src/nuits-du-mois.ts). Tout en cents.

export interface Indicateurs {
  boutique: string;
  nom: string;
  conversations: number;
  // Le coût moyen d’une conversation du chat (tri et réponses)
  coutParConversation: number | null;
  // Son évolution sur les 7 derniers jours, contre les 7 d’avant, en %
  evolution: number | null;
  reclamations: number;
  // Les réclamations pour 100 conversations
  reclamationsPour100: number | null;
  coutParReclamation: number | null;
  // Le coût chez Anthropic : chat, réclamations et part de la nuit
  depense: number;
  attendue: number;
  // La dépense projetée à la fin du mois, au rythme des jours écoulés
  projection: number;
}

export interface TableauDeBord {
  mois: string;
  // Jusqu’où le mois est lu, et la part du mois écoulée
  jusquA: string;
  joursEcoules: number;
  joursDuMois: number;
  boutiques: Indicateurs[];
  // Le traitement de nuit sert toutes les boutiques : une ligne à part
  nuit: Nuits;
}

const JOUR = 86_400_000;
// En dessous, une semaine compte trop peu de conversations pour comparer
export const MINIMUM_PAR_SEMAINE = 20;

// Le coût moyen d’une conversation sur une période [debut, fin)
function coutMoyen(lignes: LigneCout[], debut: number, fin: number): { conversations: number; cents: number | null } {
  const dedans = lignes.filter((ligne) => {
    const instant = Date.parse(`${ligne.quand.replace(" ", "T")}Z`);
    return instant >= debut && instant < fin;
  });
  const conversations = new Set(dedans.map((ligne) => ligne.client)).size;
  const cents = enCents(dedans.reduce((total, ligne) => total + ligne.cout, 0));
  return { conversations, cents: conversations ? cents / conversations : null };
}

export function tableauDeBord(boutiques: (Boutique & { slug: string })[], consommation: Consommation, nuit: Nuits, jusquA: string): TableauDeBord {
  const { debut, fin } = fenetreDuMois(consommation.mois);
  const t0 = Date.parse(debut);
  const t1 = Math.min(Date.parse(fin), Date.parse(jusquA));
  const joursDuMois = Math.round((Date.parse(fin) - t0) / JOUR);
  const joursEcoules = Math.max(0, (t1 - t0) / JOUR);
  const { reclamations } = rangerSessions(consommation.sessions, consommation.deploiementNuit);

  const lignes = boutiques.map((boutique): Indicateurs => {
    const facture = facturer(boutique, consommation);
    const chat = consommation.chat.filter((ligne) => ligne.boutique === boutique.slug);
    const conversations = new Set(chat.map((ligne) => ligne.client)).size;
    const chatCents = facture.lignes.find((ligne) => ligne.poste === "chat")?.cents ?? 0;
    const reclamationsCents = facture.lignes.find((ligne) => ligne.poste === "reclamations")?.cents ?? 0;
    const siennes = reclamations.filter((session) => session.metadata.boutique === boutique.slug).length;

    // La semaine écoulée contre la précédente, si chacune a assez de conversations
    const recente = coutMoyen(chat, t1 - 7 * JOUR, t1);
    const precedente = coutMoyen(chat, t1 - 14 * JOUR, t1 - 7 * JOUR);
    const comparable = recente.conversations >= MINIMUM_PAR_SEMAINE && precedente.conversations >= MINIMUM_PAR_SEMAINE;
    const evolution = comparable && recente.cents !== null && precedente.cents ? Math.round((100 * (recente.cents - precedente.cents)) / precedente.cents) : null;

    return {
      boutique: boutique.slug,
      nom: boutique.nom,
      conversations,
      coutParConversation: conversations ? chatCents / conversations : null,
      evolution,
      reclamations: siennes,
      reclamationsPour100: conversations ? (100 * siennes) / conversations : null,
      // Les réclamations au coût définitif seulement : une session en cours fausserait la moyenne
      coutParReclamation: siennes - facture.sansCout > 0 ? reclamationsCents / (siennes - facture.sansCout) : null,
      depense: facture.coutCents,
      attendue: enCents(boutique.plafonds.depenseMensuelle),
      projection: joursEcoules > 0 ? Math.round((facture.coutCents * joursDuMois) / joursEcoules) : 0,
    };
  });

  return {
    mois: consommation.mois,
    jusquA: new Date(t1).toISOString(),
    joursEcoules,
    joursDuMois,
    boutiques: lignes,
    // Les nuits, comptées comme npm run executions (src/nuits-du-mois.ts)
    nuit,
  };
}
