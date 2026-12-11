import type { BetaManagedAgentsSession } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";
import type { Boutique } from "./boutiques.ts";
import { coutSession } from "./couts-reclamations.ts";
import type { LigneCout } from "./couts.ts";

// La facture d’une boutique pour un mois : ce que Kalyo a dépensé chez
// Anthropic pour elle, poste par poste, puis ce que Kalyo lui refacture selon
// sa grille (boutiques/<slug>.json > facturation : une marge sur le coût, et
// un forfait mensuel). Tout se compte en cents entiers : les lignes affichées
// font exactement le total affiché.
//
// Les postes :
//   - chat : le tri et la réponse de chaque message, tirés du journal des
//     coûts (src/couts.ts) ;
//   - réclamations : les sessions d’Iris Réclamations de la boutique, au coût
//     que chaque session porte (usage.list_cost) ; celles du banc d’essai
//     (metadata.banc) ne se facturent à personne ;
//   - nuit : les exécutions du traitement de nuit servent toutes les
//     boutiques à la fois ; leur coût se partage au prorata des dossiers que
//     chaque boutique a fait instruire dans le mois.

export interface Fenetre {
  debut: string; // AAAA-MM-01T00:00:00Z
  fin: string; // le 1er du mois suivant, exclu
}

// Le mois en UTC, comme le journal des coûts et les dates de l’API
export function fenetreDuMois(mois: string): Fenetre {
  const lu = /^(\d{4})-(\d{2})$/.exec(mois);
  if (!lu) throw new Error(`Un mois s’écrit AAAA-MM, comme 2026-11 (reçu : ${mois})`);
  const annee = Number(lu[1]);
  const numero = Number(lu[2]);
  if (numero < 1 || numero > 12) throw new Error(`Le mois ${numero} n’existe pas`);
  const suivant = numero === 12 ? `${annee + 1}-01` : `${annee}-${String(numero + 1).padStart(2, "0")}`;
  return { debut: `${mois}-01T00:00:00Z`, fin: `${suivant}-01T00:00:00Z` };
}

// Le journal écrit « 2026-11-30 23:59:59 » (datetime de SQLite, en UTC) :
// on compare sur la même forme
const commeLeJournal = (iso: string) => iso.slice(0, 19).replace("T", " ");

export function dansLeMois(quand: string, { debut, fin }: Fenetre): boolean {
  const date = commeLeJournal(quand);
  return date >= commeLeJournal(debut) && date < commeLeJournal(fin);
}

export const enCents = (dollars: number) => Math.round(dollars * 100);

// Un montant en cents réparti au prorata de poids entiers, sans perdre ni
// créer un cent : chacun reçoit sa part arrondie vers le bas, puis les cents
// qui restent vont aux plus grands restes
export function repartir(cents: number, poids: Record<string, number>): Record<string, number> {
  const total = Object.values(poids).reduce((somme, valeur) => somme + valeur, 0);
  const parts: Record<string, number> = {};
  if (total === 0) return parts;
  const restes: { cle: string; reste: number }[] = [];
  let distribue = 0;
  for (const [cle, valeur] of Object.entries(poids)) {
    const exacte = (cents * valeur) / total;
    parts[cle] = Math.floor(exacte);
    distribue += parts[cle];
    restes.push({ cle, reste: exacte - Math.floor(exacte) });
  }
  restes.sort((a, b) => b.reste - a.reste || a.cle.localeCompare(b.cle));
  for (let i = 0; i < cents - distribue; i++) parts[restes[i % restes.length]!.cle]! += 1;
  return parts;
}

// Ce que les sources donnent pour un mois, toutes boutiques confondues
export interface Consommation {
  mois: string;
  chat: LigneCout[];
  sessions: BetaManagedAgentsSession[];
  // Le déploiement du traitement de nuit : ses sessions sont les nuits
  deploiementNuit: string;
  // Les dossiers instruits la nuit, par boutique, sur le mois
  dossiersDeNuit: Record<string, number>;
}

export interface LigneFacture {
  poste: "chat" | "reclamations" | "nuit";
  libelle: string;
  cents: number;
}

export interface Facture {
  boutique: string;
  nom: string;
  mois: string;
  lignes: LigneFacture[];
  coutCents: number;
  margePourcent: number;
  margeCents: number;
  forfaitCents: number;
  totalCents: number;
  // Des sessions dont l’API ne donne pas encore le coût : la facture le dit
  sansCout: number;
}

// Les sessions du mois, rangées : les réclamations d’une boutique, celles du
// banc, les nuits, et le reste (essais, sondes)
export function rangerSessions(sessions: BetaManagedAgentsSession[], deploiementNuit: string) {
  const reclamations: BetaManagedAgentsSession[] = [];
  const banc: BetaManagedAgentsSession[] = [];
  const nuits: BetaManagedAgentsSession[] = [];
  const autres: BetaManagedAgentsSession[] = [];
  for (const session of sessions) {
    if (session.metadata?.banc) banc.push(session);
    else if (session.metadata?.boutique) reclamations.push(session);
    else if (session.deployment_id === deploiementNuit) nuits.push(session);
    else autres.push(session);
  }
  return { reclamations, banc, nuits, autres };
}

const pluriel = (nombre: number, mot: string) => `${nombre} ${mot}${nombre > 1 ? "s" : ""}`;

export function facturer(boutique: Boutique & { slug: string }, consommation: Consommation): Facture {
  const { chat, sessions, deploiementNuit, dossiersDeNuit } = consommation;
  const { reclamations, nuits } = rangerSessions(sessions, deploiementNuit);

  // Le chat : les lignes du journal de la boutique, et ses conversations
  const lignesChat = chat.filter((ligne) => ligne.boutique === boutique.slug);
  const conversations = new Set(lignesChat.map((ligne) => ligne.client)).size;
  const messages = lignesChat.filter((ligne) => ligne.poste === "tri").length;
  const chatCents = enCents(lignesChat.reduce((total, ligne) => total + ligne.cout, 0));

  // Les réclamations : les sessions de la boutique ; une session sans coût
  // connu est comptée à part, pas à zéro sans le dire
  const siennes = reclamations.filter((session) => session.metadata.boutique === boutique.slug);
  // Une session encore en cours n’a pas de coût définitif : son list_cost est
  // cumulé jusque-là, ou absent tant que le suivi du coût n’est pas disponible
  const definitif = (session: BetaManagedAgentsSession) =>
    session.status !== "running" && session.status !== "rescheduling" && coutSession(session) !== null;
  const couts = siennes.map((session) => (definitif(session) ? coutSession(session) : null));
  const sansCout = couts.filter((cout) => cout === null).length;
  const reclamationsCents = enCents(couts.reduce<number>((total, cout) => total + (cout ?? 0), 0));

  // La nuit : le coût de toutes les nuits du mois, réparti sur les dossiers
  const nuitCents = enCents(nuits.reduce((total, session) => total + (coutSession(session) ?? 0), 0));
  const parts = repartir(nuitCents, dossiersDeNuit);
  const dossiers = dossiersDeNuit[boutique.slug] ?? 0;
  const tousDossiers = Object.values(dossiersDeNuit).reduce((somme, valeur) => somme + valeur, 0);

  const lignes: LigneFacture[] = [
    { poste: "chat", libelle: `Chat : ${pluriel(conversations, "conversation")}, ${pluriel(messages, "message")}`, cents: chatCents },
    { poste: "reclamations", libelle: `Réclamations : ${pluriel(siennes.length, "session")}`, cents: reclamationsCents },
    { poste: "nuit", libelle: `Nuit : ${pluriel(dossiers, "dossier")} sur ${tousDossiers}, ${pluriel(nuits.length, "exécution")}`, cents: parts[boutique.slug] ?? 0 },
  ];
  const coutCents = lignes.reduce((total, ligne) => total + ligne.cents, 0);
  const { marge, forfait } = boutique.facturation;
  const margeCents = Math.round((coutCents * marge) / 100);
  const forfaitCents = enCents(forfait);
  return {
    boutique: boutique.slug,
    nom: boutique.nom,
    mois: consommation.mois,
    lignes,
    coutCents,
    margePourcent: marge,
    margeCents,
    forfaitCents,
    totalCents: coutCents + margeCents + forfaitCents,
    sansCout,
  };
}

// Le rapprochement : ce que les factures attribuent aux boutiques, contre ce
// que l’espace de travail a coûté chez Anthropic. L’écart, c’est ce qui n’est
// attribué à personne : banc d’essai, essais dans la Console, sondes
export interface Rapprochement {
  attribueCents: number;
  espaceCents: number;
  ecartCents: number;
}

export function rapprocher(factures: Facture[], espaceCents: number): Rapprochement {
  const attribueCents = factures.reduce((total, facture) => total + facture.coutCents, 0);
  return { attribueCents, espaceCents, ecartCents: espaceCents - attribueCents };
}

// 12345 → « 123,45 $ »
export function montant(cents: number): string {
  const signe = cents < 0 ? "−" : "";
  const absolu = Math.abs(cents);
  const dollars = String(Math.floor(absolu / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${signe}${dollars},${String(absolu % 100).padStart(2, "0")} $`;
}

// La facture en Markdown, pour factures/<mois>/<slug>.md
export function factureEnMarkdown(facture: Facture, mention?: string): string {
  const lignes = [
    `# Facture ${facture.nom} : ${facture.mois}`,
    "",
    ...(mention ? [`> ${mention}`, ""] : []),
    "| Poste | Montant |",
    "| --- | ---: |",
    ...facture.lignes.map((ligne) => `| ${ligne.libelle} | ${montant(ligne.cents)} |`),
    `| **Coût chez Anthropic** | **${montant(facture.coutCents)}** |`,
    `| Marge de Kalyo (${facture.margePourcent} %) | ${montant(facture.margeCents)} |`,
    `| Forfait mensuel | ${montant(facture.forfaitCents)} |`,
    `| **Total refacturé** | **${montant(facture.totalCents)}** |`,
  ];
  if (facture.sansCout) lignes.push("", `${pluriel(facture.sansCout, "session")} sans coût définitif à la date de la facture : à reprendre à la main le mois suivant.`);
  return `${lignes.join("\n")}\n`;
}
