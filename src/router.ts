import { enregistrerTransmission, lireConversation } from "./conversations.ts";
import type { Demande } from "./repondre.ts";
import { type Tri, trier } from "./tri.ts";

// Les trois suites possibles d’une demande
export type Suite =
  // Iris répond seule, avec les fiches du catalogue pour une question produit
  | { type: "reponse"; catalogue?: boolean }
  // Iris aura besoin d’une donnée du back-office : un outil la lui donnera
  | { type: "outil"; outil: "suivre_commande" | "verifier_retour"; numeroCommande: string }
  // Un conseiller de la boutique reprend la demande
  | { type: "conseiller"; motif: string };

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
      return `outil ${suite.outil} (${suite.numeroCommande}), en attendant : conseiller`;
    case "conseiller":
      return `conseiller (${suite.motif})`;
  }
}

// Avant de répondre : trier la demande, décider de la suite, et transmettre au
// conseiller ce qui doit l’être
export async function comprendre({ boutique, client, question }: Demande) {
  // Les derniers messages donnent le contexte d’une relance (« elle arrive quand ? »)
  const contexte = lireConversation(boutique, client).slice(-6);
  const { tri, reponse, duree } = await trier(boutique, question, contexte);
  const suite = decider(tri);

  // Un conseiller reçoit la demande avec son tri, qui lui sert de résumé.
  // Les demandes qui appellent un outil le rejoignent tant que les outils
  // d’Iris n’existent pas : c’est ici qu’ils se brancheront.
  if (suite.type !== "reponse") enregistrerTransmission(boutique, client, tri);
  return { tri, suite, reponse, duree };
}

// Ce qu’Iris doit savoir de la suite pour répondre au client
export function consigneDeSuite(suite: Suite): string | undefined {
  if (suite.type === "reponse") return undefined;
  return "Cette demande vient d’être transmise à un conseiller de la boutique, avec un résumé. Dis-le au client, sans lui redemander ce qu’il a déjà donné.";
}
