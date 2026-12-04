// Les plafonds du chat : ce qu’un client peut envoyer, et à quel rythme. Ils
// bornent ce qu’un client, malveillant ou non, peut coûter.

// La longueur d’un message, en caractères
export const LONGUEUR_MAX_MESSAGE = 2000;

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
