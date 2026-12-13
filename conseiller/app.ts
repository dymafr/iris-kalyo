import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { trouverCommande } from "../kalyo-shop/base.ts";
import { AUJOURDHUI } from "../kalyo-shop/dates.ts";
import { fermerSession, type Identifiants, lireIdentifiants, ouvrirSession, premierEnvoi } from "../src/agent-gere.ts";
import { budgetDeReclamation } from "../src/boutiques.ts";
import { objectifDuDossier } from "../src/grille.ts";
import { enregistrerFiche, FICHE, ficheDuDossier, memoireDuClient } from "../src/memoire.ts";
import { apercuRemboursement, executerOutil, REMBOURSER, refusDOffice } from "../src/outils-personnalises.ts";
import { TAILLE_MAX_PIECE, TYPES_PIECES } from "../src/pieces.ts";
import { LONGUEUR_MAX_MESSAGE } from "../src/plafonds.ts";
import { chargerBoutique, listerBoutiques } from "../src/prompt.ts";
import { chargerDossier, type Dossier, enregistrerDossier, listerDossiers } from "../src/reclamations.ts";
import { ouvrirRemboursements, type Remboursements } from "../src/remboursements.ts";
import { COURRIER, DECISION, recupererSorties } from "../src/sorties.ts";
import { type AppelEnAttente, type Ligne, suivreSession } from "../src/suivi-session.ts";
import type { Ouverte, Registre } from "./registre.ts";

// L’écran Réclamations du back-office de Kalyo Shop : le conseiller y ouvre
// la session d’Iris Réclamations pour un dossier, suit l’enquête en direct,
// valide ou refuse ce que l’agent lui soumet, puis lit et valide la
// décision. Le serveur suit chaque session ouverte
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
  // Les remboursements enregistrés par l’outil rembourser
  remboursements?: Remboursements;
  // Où lire les récapitulatifs du matin (npm run recapitulatif)
  recapitulatifs?: string;
  // Le tableau de bord d’un mois et ses alertes (src/tableau-du-mois.ts)
  tableau?: (mois?: string) => Promise<object>;
  journal?: (ligne: string) => void;
}

// Un événement envoyé à une page : son nom, ses données, et l’id d’une ligne
type Envoi = (evenement: string, donnees: object, id?: string) => void;

// Un appel qui attend la réponse du conseiller : ce que la page affiche, et
// de quoi rendre sa réponse à la session
interface Attente {
  carte: Carte;
  repondre: (accord: boolean) => void;
}

// La carte d’un appel à accorder. Pour un remboursement : le calcul du
// back-office et la décision déjà écrite par l’agent
interface Carte {
  id: string;
  nom: string;
  entree: Record<string, unknown>;
  remboursement?: string;
  decision?: string | null;
}

// Une réclamation suivie : ses lignes depuis le début, les appels qui
// attendent le conseiller, et les pages qui la regardent
interface Suivie {
  lignes: Ligne[];
  attentes: Map<string, Attente>;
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
// Ce que le chat envoie pour ouvrir une réclamation
interface DepuisLeChat {
  boutique: string;
  client: string;
  commande: string;
  message: string;
  piece?: { nom: string; type: string; donnees: string };
}
const schemaDepuisLeChat = {
  type: "object",
  properties: {
    boutique: { type: "string", enum: listerBoutiques() },
    client: { type: "string", pattern: "^[A-Za-z0-9-]{1,64}$" },
    commande: { type: "string", pattern: "^KS-[0-9]{6}$" },
    message: { type: "string", minLength: 1, maxLength: LONGUEUR_MAX_MESSAGE },
    piece: {
      type: "object",
      properties: {
        nom: { type: "string", minLength: 1, maxLength: 200 },
        type: { type: "string", enum: TYPES_PIECES },
        donnees: { type: "string", maxLength: Math.ceil((TAILLE_MAX_PIECE * 4) / 3) },
      },
      required: ["nom", "type", "donnees"],
      additionalProperties: false,
    },
  },
  required: ["boutique", "client", "commande", "message"],
  additionalProperties: false,
};

// La date de dépôt d’un dossier venu du chat : le jour du back-office
// (kalyo-shop/dates.ts), à l’heure de Paris
function maintenant(): string {
  const heure = new Date().toLocaleTimeString("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" });
  return `${AUJOURDHUI}T${heure}:00+01:00`;
}

interface RouteAppel {
  Params: { id: string; appel: string };
  Body: { accord: boolean };
}

export async function creerConseiller({
  anthropic,
  registre,
  secret,
  identifiants = () => lireIdentifiants(),
  sorties = "sorties",
  remboursements = ouvrirRemboursements(),
  recapitulatifs = join("donnees", "recapitulatifs"),
  tableau,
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
      idBoutique: dossier.boutique,
      client: dossier.client,
      // Le nom du client, tel que le back-office l’a sur sa commande
      nomClient: trouverCommande(dossier.boutique, dossier.client, dossier.commande)?.destinataire.split(",")[0] ?? dossier.client,
      commande: dossier.commande,
      deposeLe: dossier.deposeLe,
      message: dossier.message,
      pieces: dossier.pieces.map((piece) => basename(piece)),
      origine: dossier.origine ?? "espace_client",
      statut: ouverte?.statut ?? "a_instruire",
      session: ouverte?.session ?? null,
      valideeLe: ouverte?.validee_le ?? null,
      remboursement: remboursements.lire(dossier.id) ?? null,
      decision: lire(DECISION),
      courrier: lire(COURRIER),
    };
  }

  // Suit la session d’un dossier jusqu’à la fin de l’instruction. Sans
  // premier envoi, c’est une reprise : la session tournait déjà
  function suivre(dossier: Dossier, ouverte: Ouverte, envoyer?: () => Promise<unknown>) {
    let relire = () => {};
    const relue = envoyer ? Promise.resolve() : new Promise<void>((fait) => (relire = fait));
    const suivie: Suivie = { lignes: [], attentes: new Map(), pages: new Set(), fin: Promise.resolve(), relue };
    suivies.set(dossier.id, suivie);
    const diffuser: Envoi = (evenement, donnees, id) => {
      for (const page of suivie.pages) page(evenement, donnees, id);
    };
    // Pose un appel au conseiller : sa carte s’affiche dans chaque page, et la
    // session attend, au repos, que le conseiller réponde
    const accorder = async (appel: AppelEnAttente) => {
      const carte: Carte = { ...appel };
      if (appel.nom === REMBOURSER) {
        // Le montant du back-office, et la décision que l’agent a déjà écrite
        carte.remboursement = apercuRemboursement(dossier, appel.entree);
        try {
          const lues = await recupererSorties(anthropic, ouverte.session, join(sorties, dossier.id), { essais: 1 });
          const decision = lues.find(({ nom }) => nom === DECISION);
          carte.decision = decision ? readFileSync(decision.chemin, "utf8") : null;
        } catch {
          // La carte se pose quand même : le conseiller lit la décision à la fin
          carte.decision = null;
        }
      }
      return new Promise<boolean>((repondre) => {
        suivie.attentes.set(appel.id, { carte, repondre });
        diffuser("accord", carte);
      });
    };
    suivie.fin = (async () => {
      try {
        const { auPlafond } = await suivreSession(anthropic, {
          session: ouverte.session,
          objectif: true,
          // Le plafond de la boutique (boutiques/<slug>.json, bloc plafonds)
          budget: budgetDeReclamation(chargerBoutique(dossier.boutique)),
          envoyer,
          reprise: !envoyer,
          // Les outils personnalisés tournent ici, dans le back-office
          executer: (appel) => executerOutil(dossier, appel, { remboursements }),
          // Le conseiller répond depuis la page ; un second remboursement se
          // refuse sans lui
          accorder,
          refuser: (appel) => refusDOffice(dossier, appel, { remboursements }),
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

  // Le dernier récapitulatif du matin, s’il y en a un
  app.get("/api/recapitulatif", async (_requete, reponse) => {
    const dernier = existsSync(recapitulatifs) ? readdirSync(recapitulatifs).filter((nom) => nom.endsWith(".json")).sort().at(-1) : undefined;
    if (!dernier) return reponse.code(204).send();
    return JSON.parse(readFileSync(join(recapitulatifs, dernier), "utf8"));
  });

  // Le tableau de bord du mois : écran Tableau de bord
  app.get<{ Querystring: { mois?: string } }>(
    "/api/tableau-de-bord",
    { schema: { querystring: { type: "object", properties: { mois: { type: "string", pattern: "^\\d{4}-\\d{2}$" } } } } },
    async (requete, reponse) => (tableau ? tableau(requete.query.mois) : reponse.code(404).send({ message: "tableau de bord absent" })),
  );

  // Les dossiers de réclamation, et leur état
  app.get("/api/reclamations", async () => listerDossiers().map((id) => resume(chargerDossier(id))));

  // Un dossier, avec sa décision une fois l’instruction finie
  app.get<Route>("/api/reclamations/:id", { schema: { params: parametres } }, async (requete, reponse) => {
    if (!listerDossiers().includes(requete.params.id)) return reponse.code(404).send({ message: "Dossier inconnu" });
    return resume(chargerDossier(requete.params.id));
  });

  // Ouvre la session d’un dossier : une session par réclamation. Rend l’ID de
  // la session, ou rien si le dossier a déjà la sienne
  async function instruireDossier(id: string): Promise<string | undefined> {
    // La place se réserve avant le premier appel à l’API
    if (registre.lire(id) || enOuverture.has(id)) return undefined;
    enOuverture.add(id);
    try {
      const dossier = chargerDossier(id);
      // La mémoire du client et l’objectif, comme npm run instruire
      const { store } = await memoireDuClient(anthropic, dossier);
      const objectif = objectifDuDossier(dossier);
      // L’agent épinglé sur la version du verrou : un ant apply sur le poste
      // ne change pas la production tant qu’on ne la redéploie pas
      const ids = identifiants();
      const { session, coffre, fichiers } = await ouvrirSession(anthropic, ids, dossier, {
        version: ids.version,
        secret,
        budget: budgetDeReclamation(chargerBoutique(dossier.boutique)),
        memoire: store,
        afficher: (texte) => journal(`${id} : ${texte.trim()}`),
      });
      registre.ouvrir({ dossier: id, session: session.id, coffre: coffre ?? null, fichiers });
      suivre(dossier, registre.lire(id) as Ouverte, () => anthropic.beta.sessions.events.send(session.id, premierEnvoi(dossier, objectif)));
      return session.id;
    } finally {
      enOuverture.delete(id);
    }
  }

  // Le conseiller ouvre la session du dossier
  app.post<Route>("/api/reclamations/:id/instruire", { schema: { params: parametres } }, async (requete, reponse) => {
    const { id } = requete.params;
    if (!listerDossiers().includes(id)) return reponse.code(404).send({ message: "Dossier inconnu" });
    const session = await instruireDossier(id);
    if (!session) return reponse.code(409).send({ message: `${id} a déjà sa session` });
    return reponse.code(201).send({ session });
  });

  // Le chat ouvre une réclamation pour un client : le dossier est créé, puis
  // sa session s’ouvre aussitôt. Une commande qui a déjà sa réclamation, venue
  // du chat ou de l’espace client, pas encore tranchée, ne s’en voit pas
  // ouvrir une seconde : le chat rend son numéro. Cette
  // route ne s’ouvre qu’au serveur du chat : en production, sur le réseau
  // interne de Kalyo, jamais aux navigateurs
  app.post<{ Body: DepuisLeChat }>("/api/reclamations", { schema: { body: schemaDepuisLeChat } }, async (requete, reponse) => {
    const { boutique, client, commande, message, piece } = requete.body;
    if (!trouverCommande(boutique, client, commande)) return reponse.code(422).send({ message: `Aucune commande ${commande} pour ce client` });
    const ouverte = listerDossiers()
      .map((id) => chargerDossier(id))
      .find((dossier) => dossier.boutique === boutique && dossier.client === client && dossier.commande === commande && !registre.lire(dossier.id)?.validee_le);
    if (ouverte) return reponse.code(200).send({ id: ouverte.id });
    // La facture que Kalyo a émise pour la commande rejoint le dossier
    const facture = join("conversations", "factures", `${commande}.pdf`);
    const dossier = enregistrerDossier(
      { boutique, client, commande, deposeLe: maintenant(), message, attendu: "", origine: "chat" },
      piece ? [{ nom: piece.nom, contenu: Buffer.from(piece.donnees, "base64") }] : [],
      existsSync(facture) ? [facture] : [],
    );
    journal(`${dossier.id} : réclamation ouverte depuis le chat de ${chargerBoutique(boutique).nom}`);
    // La session s’ouvre en arrière-plan : le chat répond au client sans
    // attendre le téléversement des pièces
    instruireDossier(dossier.id).catch((erreur) => journal(`${dossier.id} : session non ouverte, ${erreur instanceof Error ? erreur.message : erreur}`));
    return reponse.code(201).send({ id: dossier.id });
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
    // Les appels qui attendent encore le conseiller : toute la liste, qui
    // remplace celle de la page (un appel tranché pendant la coupure disparaît)
    envoyer("accords", { cartes: [...suivie.attentes.values()].map(({ carte }) => carte) });
    suivie.pages.add(envoyer);
    reponse.raw.on("close", () => suivie.pages.delete(envoyer));
  });

  // Le conseiller répond à un appel : valider ou refuser un remboursement,
  // accorder ou refuser un outil. La réponse part à la session, qui reprend
  app.post<RouteAppel>(
    "/api/reclamations/:id/appels/:appel",
    {
      schema: {
        params: { ...parametres, properties: { ...parametres.properties, appel: { type: "string", pattern: "^sevt_[A-Za-z0-9_]+$" } }, required: ["id", "appel"] },
        body: { type: "object", properties: { accord: { type: "boolean" } }, required: ["accord"] },
      },
    },
    async (requete, reponse) => {
      const suivie = suivies.get(requete.params.id);
      const attente = suivie?.attentes.get(requete.params.appel);
      if (!suivie || !attente) return reponse.code(409).send({ message: "Aucun appel en attente sous cet identifiant" });
      suivie.attentes.delete(requete.params.appel);
      for (const page of suivie.pages) page("tranche", { id: requete.params.appel, accord: requete.body.accord });
      attente.repondre(requete.body.accord);
      journal(`${requete.params.id} : ${attente.carte.nom} ${requete.body.accord ? "accordé" : "refusé"} par le conseiller`);
      return reponse.code(202).send({ accord: requete.body.accord });
    },
  );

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
