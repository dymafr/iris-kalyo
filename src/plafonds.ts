// Les plafonds du chat : ce qu’un client peut envoyer, et à quel rythme. Ils
// bornent ce qu’un client, malveillant ou non, peut coûter.

// La longueur d’un message, en caractères : le plafond le plus haut qu’une
// boutique peut demander (plafonds.longueurMessage). La route le vérifie
// boutique par boutique, et répond 413
export const LONGUEUR_MAX_MESSAGE = 2000;

// La borne de sécurité du schéma de la route, bien au-dessus de tout plafond
// de boutique : au-delà, Fastify refuse le corps (400) avant même la route
export const BORNE_DU_SERVEUR = 20_000;

// Le rythme : au plus `max` messages par client sur une fenêtre glissante. Le
// limiteur rend, pour chaque message, s’il passe, sinon dans combien de
// secondes réessayer. Gardé en mémoire : un seul serveur.
export function limiteurDeMessages({ max, fenetre }: { max: number; fenetre: number }, maintenant = Date.now) {
  const envois = new Map<string, number[]>();
  return (cle: string): { accepte: true } | { accepte: false; reessayerDans: number } => {
    const instant = maintenant();
    const recents = (envois.get(cle) ?? []).filter((envoi) => instant - envoi < fenetre);
    if (recents.length >= max) {
      envois.set(cle, recents);
      // Le plus ancien envoi de la fenêtre libère la place
      return { accepte: false, reessayerDans: Math.ceil((recents[0]! + fenetre - instant) / 1000) };
    }
    envois.set(cle, [...recents, instant]);
    return { accepte: true };
  };
}

// Un limiteur par boutique, à son propre rythme (plafonds.messagesParMinute
// de boutiques/<slug>.json), créé au premier message de la boutique. La clé
// est le client de la boutique
export function limiteursParBoutique(messagesParMinute: (boutique: string) => number, maintenant = Date.now) {
  const limiteurs = new Map<string, ReturnType<typeof limiteurDeMessages>>();
  return (boutique: string, client: string) => {
    let limiteur = limiteurs.get(boutique);
    if (!limiteur) {
      limiteur = limiteurDeMessages({ max: messagesParMinute(boutique), fenetre: 60_000 }, maintenant);
      limiteurs.set(boutique, limiteur);
    }
    return limiteur(`${boutique}/${client}`);
  };
}
