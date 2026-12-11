import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { generateur } from "./catalogue.ts";
import { listerBoutiques } from "./prompt.ts";

// Un mois de conversations du chat, simulées pour la formation : dix mille
// conversations de novembre 2026, sur les trois boutiques. Les vrais messages
// des clients restent dans la base du serveur ; ceux-ci sont écrits par un
// programme, à partir de gabarits, des produits commandés dans chaque boutique
// et d’une graine fixe : la même commande redonne le même fichier, sans aucun
// appel à l’API. Chaque conversation garde le motif qui l’a fait écrire
// (motifEcrit), pour vérifier après coup ce que l’analyse en a compris.
//
// Le fichier (conversations/mois/2026-11.jsonl, une conversation par ligne)
// n’est pas dans le dépôt : npm run mois le régénère.

export const MOTIFS = [
  "suivi",
  "retour",
  "abime",
  "conseil",
  "facture",
  "modification",
  "panne",
  "autre",
] as const;
export type Motif = (typeof MOTIFS)[number];

export interface ConversationDuMois {
  id: string; // atelier-lumen-00042 : sert de custom_id dans le lot
  boutique: string;
  le: string; // AAAA-MM-JJ
  messages: string[]; // les messages du client, dans l’ordre
  motifEcrit: Motif;
}

export const FICHIER_MOIS = "conversations/mois/2026-11.jsonl";

// La part de chaque motif et de chaque boutique dans le mois
const POIDS_MOTIFS: Record<Motif, number> = {
  suivi: 30,
  retour: 18,
  conseil: 15,
  abime: 10,
  facture: 8,
  modification: 8,
  panne: 6,
  autre: 5,
};
const POIDS_BOUTIQUES: Record<string, number> = { "atelier-lumen": 45, "bivouac-boreal": 35, "thes-de-la-brume": 20 };

// Les gabarits de chaque motif : {commande}, {jours}, {transporteur}, et le
// produit avec son article : {le}, {Le} (en début de phrase), {mon}, {Mon},
// {du} et {un} donnent « la lampe à poser Dune », « mon réchaud Tison »…
const GABARITS: Record<Motif, string[]> = {
  suivi: [
    "Bonjour, ma commande {commande} n’est toujours pas arrivée, elle en est où ?",
    "Je n’ai rien reçu depuis {jours} jours, commande {commande}. Vous pouvez vérifier ?",
    "Le suivi {transporteur} n’a pas bougé depuis lundi, c’est normal ?",
    "Bonsoir, quand est-ce que je vais recevoir {mon} ?",
    "Mon colis est indiqué livré mais je n’ai rien dans ma boîte aux lettres.",
    "Vous pouvez me donner le numéro de suivi de la commande {commande} ?",
  ],
  retour: [
    "Je voudrais renvoyer {mon}, finalement ça ne me plaît pas.",
    "Comment je fais pour échanger {le} contre un autre modèle ?",
    "Bonjour, je peux encore retourner la commande {commande} ? Je l’ai reçue il y a {jours} jours.",
    "J’ai commandé {un} mais ça ne convient pas, je peux me faire rembourser ?",
    "Où est-ce que je trouve l’étiquette de retour ?",
  ],
  abime: [
    "Le carton était écrasé à l’arrivée, et il y a de la casse sur {mon} : je fais comment ?",
    "Bonjour, le colis {commande} est arrivé ouvert, et il y a une rayure sur {le}.",
    "Il manque une pièce dans le carton {du}.",
    "J’ai reçu {le} avec un défaut. Je vous envoie une photo ?",
    "Ce que j’ai reçu n’est pas {le} que j’ai commandé.",
  ],
  conseil: [
    "{Le}, ça convient pour un usage quotidien ?",
    "Vous avez {le} dans une autre couleur ?",
    "Quelle différence entre {le} et le modèle au-dessus ?",
    "Bonjour, je cherche un cadeau, vous me conseillez {le} ?",
    "{Le} est de nouveau en stock quand ?",
    "Comment on entretient {le} ?",
  ],
  facture: [
    "Je n’ai pas reçu la facture de la commande {commande}.",
    "On m’a débité deux fois pour la même commande, vous pouvez regarder ?",
    "Mon remboursement n’est toujours pas arrivé, ça fait {jours} jours.",
    "Je peux avoir une facture au nom de ma société ?",
    "Le code promo n’a pas été appliqué sur ma commande {commande}.",
  ],
  modification: [
    "Je me suis trompé d’adresse sur la commande {commande}, vous pouvez la changer ?",
    "Je voudrais annuler ma commande {commande}, elle est partie ?",
    "Est-ce que je peux ajouter {un} à ma commande en cours ?",
    "Je préfère finalement une livraison en point relais pour {commande}.",
  ],
  panne: [
    "{Mon} ne fonctionne plus après {jours} jours, c’est sous garantie ?",
    "{Le} a un défaut apparu au bout d’une semaine, qu’est-ce que je peux faire ?",
    "Bonjour, {le} ne marche plus depuis la première utilisation, c’est réparable ?",
    "{Mon} a lâché au bout d’un mois, vous faites des réparations ?",
  ],
  autre: [
    "Vous avez une boutique physique où voir les produits ?",
    "Bonjour, je suis journaliste, je peux parler à quelqu’un de la marque ?",
    "Bravo pour le service, ma commande est parfaite !",
    "Vous recrutez en ce moment ?",
    "Est-ce que vous livrez en Suisse ?",
    "Je voudrais me désinscrire de votre lettre d’information.",
  ],
};

// Le genre de chaque nom de produit, d’après son premier mot. Les noms de thé
// gardent leur majuscule ; les autres prennent une minuscule dans la phrase.
const GENRES: Record<string, "f" | "m" | "pl"> = {
  lampe: "f", suspension: "f", applique: "f", ampoule: "f", tente: "f", chaussure: "f", cartouche: "f",
  polaire: "f", popote: "f", veste: "f", théière: "f", sac: "m", filtre: "m", matelas: "m", réchaud: "m",
  earl: "m", oolong: "m", sencha: "m", "sous-bois": "m", chaussettes: "pl", bâtons: "pl",
};
const THES = new Set(["earl", "oolong", "sencha", "sous-bois"]);

export function avecArticle(nom: string, article: "le" | "mon" | "du" | "un"): string {
  const premier = (nom.split(" ")[0] ?? "").toLowerCase();
  const genre = GENRES[premier] ?? "m";
  const texte = THES.has(premier) ? nom : nom[0]?.toLowerCase() + nom.slice(1);
  const voyelle = /^[aeéèêiouyh]/i.test(texte);
  const articles = {
    le: { m: voyelle ? "l’" : "le ", f: voyelle ? "l’" : "la ", pl: "les " },
    mon: { m: "mon ", f: voyelle ? "mon " : "ma ", pl: "mes " },
    du: { m: voyelle ? "de l’" : "du ", f: voyelle ? "de l’" : "de la ", pl: "des " },
    un: { m: "un ", f: "une ", pl: "des " },
  };
  return articles[article][genre] + texte;
}

// La relance d’une conversation en plusieurs messages
const RELANCES = [
  "Merci de me répondre vite.",
  "Et vous pouvez me dire dans combien de temps ?",
  "Je n’ai pas compris, vous pouvez reformuler ?",
  "D’accord, et je dois faire quoi maintenant ?",
  "C’est la deuxième fois que je vous écris.",
];
const SALUTATIONS = ["", "Bonjour, ", "Bonsoir, ", "Bonjour ! "];

const TRANSPORTEURS: Record<string, string[]> = {
  "atelier-lumen": ["Colissimo", "DHL"],
  "bivouac-boreal": ["Mondial Relay", "Colissimo"],
  "thes-de-la-brume": ["Colissimo"],
};

// Le nom court d’un produit commandé dans la boutique : « Lampe à poser Dune »
function produitsDe(boutique: string): string[] {
  const { commandes } = JSON.parse(readFileSync(`kalyo-shop/base/${boutique}.json`, "utf8")) as {
    commandes: { articles: { nom: string }[] }[];
  };
  const noms = commandes.flatMap((commande) => commande.articles.map((article) => article.nom.split(",")[0] as string));
  // Les produits au pluriel (« Bâtons Appui ») restent hors des gabarits, écrits au singulier
  return [...new Set(noms)].filter((nom) => GENRES[(nom.split(" ")[0] ?? "").toLowerCase()] !== "pl");
}

function tirerSelonPoids<T extends string>(hasard: () => number, poids: Record<T, number>): T {
  const total = Object.values<number>(poids).reduce((somme, valeur) => somme + valeur, 0);
  let tirage = hasard() * total;
  for (const [cle, valeur] of Object.entries(poids) as [T, number][]) {
    tirage -= valeur;
    if (tirage < 0) return cle;
  }
  return Object.keys(poids)[0] as T;
}

export function genererMois(nombre = 10_000, graine = 2611): ConversationDuMois[] {
  const hasard = generateur(graine);
  const choisir = <T>(liste: T[]): T => liste[Math.floor(hasard() * liste.length)] as T;
  const produits = Object.fromEntries(listerBoutiques().map((boutique) => [boutique, produitsDe(boutique)]));
  const numeros = new Map<string, number>();
  const conversations: ConversationDuMois[] = [];
  for (let i = 0; i < nombre; i++) {
    const boutique = tirerSelonPoids(hasard, POIDS_BOUTIQUES);
    const motifEcrit = tirerSelonPoids(hasard, POIDS_MOTIFS);
    const produit = choisir(produits[boutique] ?? ["produit"]);
    const remplir = (gabarit: string) =>
      gabarit
        .replace(/\{(le|Le|mon|Mon|du|un)\}/, (_, article: string) => {
          const texte = avecArticle(produit, article.toLowerCase() as "le" | "mon" | "du" | "un");
          return article[0] === article[0]?.toUpperCase() ? texte[0]?.toUpperCase() + texte.slice(1) : texte;
        })
        .replace("{commande}", `KS-${String(100_000 + Math.floor(hasard() * 900_000))}`)
        .replace("{jours}", String(2 + Math.floor(hasard() * 25)))
        .replace("{transporteur}", choisir(TRANSPORTEURS[boutique] ?? ["Colissimo"]));
    const premier = remplir(choisir(GABARITS[motifEcrit]));
    const salutation = premier.startsWith("Bonjour") || premier.startsWith("Bonsoir") ? "" : choisir(SALUTATIONS);
    // Après une virgule, la phrase continue en minuscule ; après « ! », elle repart
    const suite = salutation.endsWith(", ") ? premier[0]?.toLowerCase() + premier.slice(1) : premier;
    const messages = [salutation + suite];
    // Une conversation sur trois a une relance
    if (hasard() < 0.33) messages.push(choisir(RELANCES));
    const numero = (numeros.get(boutique) ?? 0) + 1;
    numeros.set(boutique, numero);
    conversations.push({
      id: `${boutique}-${String(numero).padStart(5, "0")}`,
      boutique,
      le: `2026-11-${String(1 + Math.floor(hasard() * 30)).padStart(2, "0")}`,
      messages,
      motifEcrit,
    });
  }
  return conversations;
}

export function ecrireMois(conversations: ConversationDuMois[], fichier = FICHIER_MOIS) {
  mkdirSync(dirname(fichier), { recursive: true });
  writeFileSync(fichier, `${conversations.map((conversation) => JSON.stringify(conversation)).join("\n")}\n`);
}

export function lireMois(fichier = FICHIER_MOIS): ConversationDuMois[] {
  return readFileSync(fichier, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((ligne) => JSON.parse(ligne) as ConversationDuMois);
}
