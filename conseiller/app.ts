import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { trouverCommande } from "../kalyo-shop/base.ts";
import { BUDGET_DOSSIER, fermerSession, type Identifiants, lireIdentifiants, ouvrirSession, premierEnvoi } from "../src/agent-gere.ts";
import { objectifDuDossier } from "../src/grille.ts";
import { enregistrerFiche, FICHE, ficheDuDossier, memoireDuClient } from "../src/memoire.ts";
import { executerOutil } from "../src/outils-personnalises.ts";
import { chargerBoutique } from "../src/prompt.ts";
import { chargerDossier, type Dossier, listerDossiers } from "../src/reclamations.ts";
import { COURRIER, DECISION, recupererSorties } from "../src/sorties.ts";
import { type Ligne, suivreSession } from "../src/suivi-session.ts";
import type { Ouverte, Registre } from "./registre.ts";

// L’écran Réclamations du back-office de Kalyo Shop : le conseiller y ouvre
// la session d’Iris Réclamations pour un dossier, suit l’enquête en direct,
// puis lit et valide la décision. Le serveur suit chaque session ouverte
// (src/suivi-session.ts) et relaie ses lignes aux pages ouvertes, en
// Server-Sent Events.

export interface OptionsConseiller {
  anthropic: Anthropic;
  registre: Registre;
  // Le secret qui signe le jeton du serveur MCP (MCP_KALYO_SHOP_SECRET)
  secret?: string;
  // Les ID de l’agent et de l’environnement : claude-lock.json par défaut
  identifiants?: () => Identifiants;
  // Où ranger les sorties de chaque dossier : sorties/<dossier>/
  sorties?: string;
  journal?: (ligne: string) => void;
}

// Un événement envoyé à une page : son nom, ses données, et l’id d’une ligne
type Envoi = (evenement: string, donnees: object, id?: string) => void;

// Une réclamation suivie : ses lignes depuis le début, et les pages qui la
// regardent
interface Suivie {
  lignes: Ligne[];
  pages: Set<Envoi>;
  fin: Promise<void>;
  // Résolue quand l’historique est relu (après un redémarrage du serveur) :
  // avant, une page qui se reconnecte ne retrouverait pas sa dernière ligne
  relue: Promise<void>;
}

const parametres = {
  type: "object",
  properties: { id: { type: "string", pattern: "^KS-[0-9]{6}(-[0-9]+)?$" } },
  required: ["id"],
};
interface Route {
  Params: { id: string };
}

export async function creerConseiller({
  anthropic,
  registre,
  secret,
  identifiants = () => lireIdentifiants(),
  sorties = "sorties",
  journal = (ligne: string) => console.log(ligne),
}: OptionsConseiller) {
  const app = Fastify();
  await app.register(fastifyStatic, { root: resolve("conseiller/page") });
  const suivies = new Map<string, Suivie>();
  // Les dossiers dont la session est en train de s’ouvrir : un second clic
  // n’ouvre pas une seconde session payante
  const enOuverture = new Set<string>();

  // Ce que la page affiche d’un dossier : de quoi le reconnaître, son état,
  // puis la décision et le courrier une fois écrits
  function resume(dossier: Dossier) {
    const ouverte = registre.lire(dossier.id);
    const lire = (nom: string) => {
      const chemin = join(sorties, dossier.id, nom);
      return ouverte && ouverte.statut !== "en_cours" && existsSync(chemin) ? readFileSync(chemin, "utf8") : null;
    };
    return {
      id: dossier.id,
      boutique: chargerBoutique(dossier.boutique).nom,
      client: dossier.client,
      // Le nom du client, tel que le back-office l’a sur sa commande
      nomClient: trouverCommande(dossier.boutique, dossier.client, dossier.commande)?.destinataire.split(",")[0] ?? dossier.client,
      commande: dossier.commande,
      deposeLe: dossier.deposeLe,
      message: dossier.message,
      pieces: dossier.pieces.map((piece) => basename(piece)),
      statut: ouverte?.statut ?? "a_instruire",
      session: ouverte?.session ?? null,
      valideeLe: ouverte?.validee_le ?? null,
      decision: lire(DECISION),
      courrier: lire(COURRIER),
    };
  }

  // Suit la session d’un dossier jusqu’à la fin de l’instruction. Sans
  // premier envoi, c’est une reprise : la session tournait déjà
  function suivre(dossier: Dossier, ouverte: Ouverte, envoyer?: () => Promise<unknown>) {
    let relire = () => {};
    const relue = envoyer ? Promise.resolve() : new Promise<void>((fait) => (relire = fait));
    const suivie: Suivie = { lignes: [], pages: new Set(), fin: Promise.resolve(), relue };
    suivies.set(dossier.id, suivie);
    const diffuser: Envoi = (evenement, donnees, id) => {
      for (const page of suivie.pages) page(evenement, donnees, id);
    };
    suivie.fin = (async () => {
      try {
        const { auPlafond } = await suivreSession(anthropic, {
          session: ouverte.session,
          objectif: true,
          budget: BUDGET_DOSSIER,
          envoyer,
          reprise: !envoyer,
          // Les outils personnalisés tournent ici, dans le back-office
          executer: (appel) => executerOutil(dossier, appel),
          surLigne: (ligne) => {
            suivie.lignes.push(ligne);
            diffuser("ligne", ligne, ligne.id);
          },
          surReprise: (relus) => {
            journal(`${dossier.id} : session ${ouverte.session} reprise, ${relus} événements relus dans l’historique`);
            relire();
          },
        });
        // La fin d’une instruction, une seule fois : les sorties téléchargées,
        // le coffre fermé, les fichiers supprimés. Une instruction que le
        // suivi n’avait pas pu finir (erreur) se finit à la reprise
        if (ouverte.statut === "en_cours" || ouverte.statut === "erreur") {
          await recupererSorties(anthropic, ouverte.session, join(sorties, dossier.id), auPlafond ? { essais: 1 } : {});
          await fermerSession(anthropic, ouverte);
          registre.changerStatut(dossier.id, auPlafond ? "au_plafond" : "terminee");
          journal(`${dossier.id} : instruction ${auPlafond ? "arrêtée à son plafond" : "terminée"}, sorties dans ${join(sorties, dossier.id)}/`);
        }
      } catch (erreur) {
        journal(`${dossier.id} : suivi interrompu, ${erreur instanceof Error ? erreur.message : erreur}`);
        // Une instruction déjà finie le reste : seule la relecture a échoué
        const statut = registre.lire(dossier.id)?.statut;
        if (statut === "en_cours" || statut === "erreur") registre.changerStatut(dossier.id, "erreur");
      }
      relire();
      diffuser("etat", { statut: registre.lire(dossier.id)?.statut });
    })();
  }

  // Au démarrage : reprendre chaque session du registre. Celles qui ont
  // tourné pendant l’arrêt du serveur se relisent dans leur historique
  async function reprendre() {
    for (const ouverte of registre.lister()) suivre(chargerDossier(ouverte.dossier), ouverte);
  }

  // Les dossiers de réclamation, et leur état
  app.get("/api/reclamations", async () => listerDossiers().map((id) => resume(chargerDossier(id))));

  // Un dossier, avec sa décision une fois l’instruction finie
  app.get<Route>("/api/reclamations/:id", { schema: { params: parametres } }, async (requete, reponse) => {
    if (!listerDossiers().includes(requete.params.id)) return reponse.code(404).send({ message: "Dossier inconnu" });
    return resume(chargerDossier(requete.params.id));
  });

  // Le conseiller ouvre la session du dossier : une session par réclamation
  app.post<Route>("/api/reclamations/:id/instruire", { schema: { params: parametres } }, async (requete, reponse) => {
    const { id } = requete.params;
    if (!listerDossiers().includes(id)) return reponse.code(404).send({ message: "Dossier inconnu" });
    // La place se réserve avant le premier appel à l’API
    if (registre.lire(id) || enOuverture.has(id)) return reponse.code(409).send({ message: `${id} a déjà sa session` });
    enOuverture.add(id);
    try {
      const dossier = chargerDossier(id);
      // La mémoire du client et l’objectif, comme npm run instruire
      const { store } = await memoireDuClient(anthropic, dossier);
      const objectif = objectifDuDossier(dossier);
      const { session, coffre, fichiers } = await ouvrirSession(anthropic, identifiants(), dossier, {
        secret,
        memoire: store,
        afficher: (texte) => journal(`${id} : ${texte.trim()}`),
      });
      registre.ouvrir({ dossier: id, session: session.id, coffre: coffre ?? null, fichiers });
      suivre(dossier, registre.lire(id) as Ouverte, () => anthropic.beta.sessions.events.send(session.id, premierEnvoi(dossier, objectif)));
      return reponse.code(201).send({ session: session.id });
    } finally {
      enOuverture.delete(id);
    }
  });

  // L’enquête en direct, en Server-Sent Events. Chaque ligne porte l’id de
  // son événement : le navigateur qui se reconnecte le renvoie dans
  // Last-Event-ID, et ne reçoit que ce qu’il n’a pas encore
  app.get<Route>("/api/reclamations/:id/flux", { schema: { params: parametres } }, async (requete, reponse) => {
    const suivie = suivies.get(requete.params.id);
    if (!suivie) return reponse.code(404).send({ message: "Aucune session suivie pour ce dossier" });
    // Juste après un redémarrage, l’historique se relit d’abord
    await suivie.relue;
    reponse.hijack();
    reponse.raw.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" });
    const envoyer: Envoi = (evenement, donnees, id) =>
      void reponse.raw.write(`${id ? `id: ${id}\n` : ""}event: ${evenement}\ndata: ${JSON.stringify(donnees)}\n\n`);
    // Une seconde avant chaque nouvelle tentative du navigateur
    reponse.raw.write("retry: 1000\n\n");
    envoyer("etat", { statut: registre.lire(requete.params.id)?.statut });
    const derniere = requete.headers["last-event-id"];
    const rang = derniere ? suivie.lignes.findIndex((ligne) => ligne.id === derniere) : -1;
    // Une ligne que le serveur ne connaît pas : la page repart du début
    if (derniere && rang === -1) envoyer("reprise", {});
    for (const ligne of suivie.lignes.slice(rang + 1)) envoyer("ligne", ligne, ligne.id);
    suivie.pages.add(envoyer);
    reponse.raw.on("close", () => suivie.pages.delete(envoyer));
  });

  // Le conseiller valide la décision : la fiche rédigée par l’agent entre dans
  // la mémoire du client (comme au terminal, depuis npm run instruire)
  app.post<Route>("/api/reclamations/:id/decision", { schema: { params: parametres } }, async (requete, reponse) => {
    const { id } = requete.params;
    const ouverte = registre.lire(id);
    const fiche = join(sorties, id, FICHE);
    if (ouverte?.statut !== "terminee" || !existsSync(fiche)) return reponse.code(409).send({ message: "Aucune décision à valider" });
    if (ouverte.validee_le) return reponse.code(409).send({ message: "Décision déjà validée" });
    const dossier = chargerDossier(id);
    const { store } = await memoireDuClient(anthropic, dossier);
    await enregistrerFiche(anthropic, store, dossier, readFileSync(fiche, "utf8"));
    registre.valider(id);
    journal(`${id} : décision validée, fiche ${ficheDuDossier(dossier)} enregistrée dans ${store.name}`);
    return resume(dossier);
  });

  return { app, reprendre, fin: (id: string) => suivies.get(id)?.fin };
}
