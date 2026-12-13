import { enregistrerTransmission, lireConversation } from "./conversations.ts";
import { enregistrerCout } from "./couts.ts";
import { appelleUneReclamation, ouvrirReclamation } from "./escalade.ts";
import { pseudonyme } from "./pseudonyme.ts";
import type { Demande } from "./repondre.ts";
import { MODELE_TRI, type Tri, trier } from "./tri.ts";

// Les trois suites possibles d’une demande
export type Suite =
  // Iris répond seule, avec les fiches du catalogue pour une question produit
  | { type: "reponse"; catalogue?: boolean }
  // Iris a besoin d’une donnée du back-office : un de ses outils la lui donne
  | { type: "outil"; outil: "suivre_commande" | "verifier_retour"; numeroCommande: string }
  // Un conseiller de la boutique reprend la demande
  | { type: "conseiller"; motif: string }
  // Un produit abîmé : le chat ouvre une réclamation, qu’Iris Réclamations
  // instruit et qu’un conseiller tranche
  | { type: "reclamation"; motif: string; dossier: string };

// La décision, écrite en code et non demandée au modèle : chaque règle se lit,
// se teste, et ne coûte aucun appel à l’API.
export function decider(tri: Tri): Suite {
  // La sécurité, l’argent, une échéance : un conseiller, tout de suite
  if (tri.urgence === "haute") return { type: "conseiller", motif: "urgence haute" };
  // Une demande ambiguë : Iris pose d’abord sa question au client
  if (tri.clarification) return { type: "reponse" };

  switch (tri.intention) {
    case "suivi_livraison":
      return tri.numeroCommande
        ? { type: "outil", outil: "suivre_commande", numeroCommande: tri.numeroCommande }
        : { type: "reponse" };
    case "retour_echange":
      return tri.numeroCommande
        ? { type: "outil", outil: "verifier_retour", numeroCommande: tri.numeroCommande }
        : { type: "reponse" };
    case "produit_abime":
    case "remboursement":
    case "modifier_commande":
    case "paiement_facture":
      return { type: "conseiller", motif: tri.intention };
    case "question_produit":
      return { type: "reponse", catalogue: true };
    case "hors_perimetre":
    case "autre":
      return { type: "reponse" };
  }
}

// La suite en clair, pour les journaux et le terminal
export function decrireSuite(suite: Suite): string {
  switch (suite.type) {
    case "reponse":
      return suite.catalogue ? "réponse d’Iris, avec le catalogue" : "réponse d’Iris";
    case "outil":
      return `outil ${suite.outil} (${suite.numeroCommande})`;
    case "conseiller":
      return `conseiller (${suite.motif})`;
    case "reclamation":
      return `réclamation ${suite.dossier} (${suite.motif})`;
  }
}

// Avant de répondre : trier la demande, décider de la suite, et transmettre au
// conseiller ce qui doit l’être
export async function comprendre(demande: Demande) {
  const { boutique, client, question } = demande;
  // Les derniers messages donnent le contexte d’une relance (« elle arrive quand ? »)
  const contexte = lireConversation(boutique, client).slice(-6);
  const { tri, reponse, duree } = await trier(boutique, question, contexte, MODELE_TRI, pseudonyme(boutique, client));
  // Le tri entre au journal des coûts, sous sa boutique et sa conversation
  enregistrerCout({ boutique, client, poste: "tri", modele: MODELE_TRI, usages: [reponse.usage] });
  let suite = decider(tri);

  // Un conseiller reçoit la demande avec son tri, qui lui sert de résumé. Une
  // demande qui appelle un outil reste à Iris : elle consulte le back-office.
  if (suite.type === "conseiller") {
    enregistrerTransmission(boutique, client, tri);
    // Un produit abîmé, avec sa commande : le back-office ouvre la réclamation
    if (appelleUneReclamation(tri)) {
      const dossier = await ouvrirReclamation(demande, tri);
      if (dossier) suite = { type: "reclamation", motif: suite.motif, dossier };
    }
  }
  return { tri, suite, reponse, duree };
}

// Ce qu’Iris doit savoir de la suite pour répondre au client
export function consigneDeSuite(suite: Suite): string | undefined {
  if (suite.type === "reclamation") {
    return `Une réclamation vient d’être ouverte pour ce client, dossier ${suite.dossier} : elle est instruite, puis un conseiller de la boutique la tranche et lui écrit. Dis-le au client avec ce numéro de dossier, sans annoncer de décision ni de délai, et sans lui redemander ce qu’il a déjà donné.`;
  }
  if (suite.type !== "conseiller") return undefined;
  return "Cette demande vient d’être transmise à un conseiller de la boutique, avec un résumé. Dis-le au client, sans lui redemander ce qu’il a déjà donné, et sans annoncer ce que le conseiller décidera ou proposera.";
}
