// Le client HTTP du back-office de Kalyo Shop (dossier kalyo-shop/, lancé à
// part : npm run kalyo-shop)
export const KALYO_SHOP_URL = process.env.KALYO_SHOP_URL ?? "http://localhost:3100";

// Qui écrit à Iris : la boutique dont le site affiche le chat, et le client.
// Les deux viennent de la session, jamais du modèle.
export interface Session {
  boutique: string;
  client: string;
}

// Une erreur renvoyée par le back-office : son statut HTTP, et sa phrase
export class ErreurBackOffice extends Error {
  constructor(
    message: string,
    readonly statut: number,
  ) {
    super(message);
  }
}

// Toutes les adresses partent des commandes du client, dans sa boutique.
// Chaque morceau est encodé : un numéro de commande écrit par le modèle reste un
// seul morceau de l’adresse, et ne peut pas désigner les commandes d’un autre.
async function lire(session: Session, ...chemin: string[]): Promise<unknown> {
  const morceaux = ["boutiques", session.boutique, "clients", session.client, "commandes", ...chemin];
  const reponse = await fetch(`${KALYO_SHOP_URL}/${morceaux.map(encodeURIComponent).join("/")}`);
  if (!reponse.ok) {
    const { message } = (await reponse.json()) as { message: string };
    throw new ErreurBackOffice(message, reponse.status);
  }
  return reponse.json();
}

export const backOffice = {
  commandes: (session: Session) => lire(session),
  commande: (session: Session, numero: string) => lire(session, numero),
  suivi: (session: Session, numero: string) => lire(session, numero, "suivi"),
  retour: (session: Session, numero: string) => lire(session, numero, "retour"),
};
