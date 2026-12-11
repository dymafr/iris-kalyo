import Anthropic from "@anthropic-ai/sdk";

// La file d’attente des réponses d’Iris, devant l’API. Un pic de messages (une
// vente privée, une newsletter) ne doit pas partir d’un bloc : au-delà de sa
// limite par minute, ou d’une hausse trop brusque (la limite de rampe), l’API
// répond 429. La file borne le nombre de réponses en cours, dit à chaque client
// sa place, et règle sa limite sur ce que répond l’API :
//   - un 429 avec retry-after : la limite est divisée par deux, et plus rien ne
//     part avant ce délai ;
//   - une minute sans 429 : la limite remonte d’un cran, jusqu’à son maximum.
// C’est ce que la documentation demande après une limite de rampe : tenir un
// niveau qui passe, puis monter d’un cran par minute au plus.

export class FileSaturee extends Error {
  constructor(readonly position: number) {
    super(`File d’attente saturée : ${position} demandes devant`);
  }
}

interface EnAttente {
  partir: () => void;
  surPosition?: (position: number) => void;
}

export interface ReglagesFile {
  depart?: number; // réponses en cours au départ
  max?: number; // réponses en cours au plus
  min?: number;
  palier?: number; // ms sans 429 avant de monter d’un cran
  attenteMax?: number; // places devant au-delà desquelles on n’attend plus
  maintenant?: () => number;
}

export class FileAttente {
  limite: number;
  enCours = 0;
  private readonly file: EnAttente[] = [];
  private pauseJusqua = 0;
  private dernierCran: number;
  private readonly max: number;
  private readonly min: number;
  private readonly palier: number;
  private readonly attenteMax: number;
  private readonly maintenant: () => number;
  // Ce qui s’est passé, pour les journaux et l’essai de charge
  readonly compteurs = { servies: 0, attendues: 0, refusees: 0, limites: 0, limiteMin: Number.POSITIVE_INFINITY };

  constructor({ depart = 4, max = 16, min = 1, palier = 60_000, attenteMax = 20, maintenant = Date.now }: ReglagesFile = {}) {
    this.limite = depart;
    this.max = max;
    this.min = min;
    this.palier = palier;
    this.attenteMax = attenteMax;
    this.maintenant = maintenant;
    this.dernierCran = maintenant();
    this.compteurs.limiteMin = depart;
  }

  get enAttente() {
    return this.file.length;
  }

  // Exécute travail quand une place se libère. surPosition reçoit la place du
  // client à chaque changement (1 : le prochain). Trop de monde devant :
  // FileSaturee, sans attendre, et l’appelant passe à une réponse de secours.
  async executer<T>(travail: () => Promise<T>, surPosition?: (position: number) => void): Promise<T> {
    if (this.peutPartir()) {
      this.enCours += 1;
    } else {
      if (this.file.length >= this.attenteMax) {
        this.compteurs.refusees += 1;
        throw new FileSaturee(this.file.length);
      }
      this.compteurs.attendues += 1;
      await new Promise<void>((partir) => {
        this.file.push({ partir, surPosition });
        surPosition?.(this.file.length);
      });
    }
    try {
      const resultat = await travail();
      this.compteurs.servies += 1;
      this.signalerSucces();
      return resultat;
    } finally {
      this.enCours -= 1;
      this.liberer();
    }
  }

  // Une limite atteinte (429) : moitié moins de réponses en cours, et une pause
  // du temps que dit retry-after. Les 429 d’une même rafale, pendant la pause,
  // la prolongent sans diviser encore.
  signalerLimite(reessayerDans: number) {
    this.compteurs.limites += 1;
    if (this.maintenant() >= this.pauseJusqua) this.limite = Math.max(this.min, Math.floor(this.limite / 2));
    this.compteurs.limiteMin = Math.min(this.compteurs.limiteMin, this.limite);
    this.pauseJusqua = Math.max(this.pauseJusqua, this.maintenant() + reessayerDans * 1000);
    this.dernierCran = this.maintenant();
    setTimeout(() => this.liberer(), reessayerDans * 1000).unref?.();
  }

  // Une réponse passée : au bout d’un palier sans limite, un cran de plus
  signalerSucces() {
    const maintenant = this.maintenant();
    if (this.limite < this.max && maintenant - this.dernierCran >= this.palier) {
      this.limite += 1;
      this.dernierCran = maintenant;
    }
  }

  private peutPartir() {
    return this.maintenant() >= this.pauseJusqua && this.enCours < this.limite;
  }

  private liberer() {
    while (this.file.length && this.peutPartir()) {
      const suivant = this.file.shift() as EnAttente;
      this.enCours += 1;
      suivant.partir();
    }
    this.file.forEach(({ surPosition }, rang) => surPosition?.(rang + 1));
  }
}

// Ce que dit une erreur de l’API sur la suite à donner
export type Panne = "plafond-depenses" | "rampe" | "limite" | "surcharge" | "autre";
export function classerPanne(erreur: unknown): Panne {
  // Le plafond de dépenses du niveau : 429 sans retry-after, et rien ne passe
  // avant le 1er du mois suivant, sauf hausse obtenue entre-temps. Le SDK le
  // reconnaît à son code (enforced_spend_limit_reached).
  if (erreur instanceof Anthropic.EnforcedSpendLimitReachedError) return "plafond-depenses";
  // Le plafond que l’organisation (ou l’espace de travail) s’est fixé : un 400
  // sans code, que seul son message distingue. Réessayer ne sert à rien.
  if (erreur instanceof Anthropic.BadRequestError && erreur.apiMessage?.startsWith("You have reached your")) return "plafond-depenses";
  if (erreur instanceof Anthropic.RampLimitExceededError) return "rampe";
  if (erreur instanceof Anthropic.RateLimitError) return "limite";
  if (erreur instanceof Anthropic.APIError && erreur.status === 529) return "surcharge";
  return "autre";
}

// La file voit chaque réponse de l’API, nouvelles tentatives du SDK comprises :
// ce fetch, donné au client (creerClient({ fetch })), lui signale chaque 429
// qui porte un retry-after. Sans lui, le SDK réessaie seul, et la file
// n’apprendrait la limite qu’après l’échec de toutes les tentatives.
export function observerLimites(file: FileAttente, suivant: typeof fetch = fetch): typeof fetch {
  return async (adresse, options) => {
    const reponse = await suivant(adresse, options);
    const delai = Number(reponse.headers.get("retry-after"));
    if (reponse.status === 429 && Number.isFinite(delai) && delai > 0) file.signalerLimite(delai);
    return reponse;
  };
}

// La file des réponses d’Iris, une par processus : le serveur du chat y fait
// passer chaque réponse, et le client de la boucle (src/agent.ts) lui signale
// chaque 429. Quatre réponses en cours au départ, seize au plus ; vingt
// clients en attente au plus, au-delà la réponse de secours.
export const fileDesReponses = new FileAttente({ depart: 4, max: 16, attenteMax: 20 });
