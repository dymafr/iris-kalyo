// L’écran Réclamations : la liste des dossiers, le dossier choisi, et
// l’enquête d’Iris Réclamations en direct. Le flux est un EventSource : le
// navigateur se reconnecte seul, et renvoie l’id de la dernière ligne reçue
// (Last-Event-ID) ; le serveur ne lui renvoie que la suite.

const STATUTS = {
  a_instruire: "À instruire",
  en_cours: "En cours",
  terminee: "Décision prête",
  validee: "Validée",
  au_plafond: "Budget atteint",
  erreur: "Erreur",
};
const ICONES = {
  message: "💬",
  outil: "🔧",
  "sous-agent": "🤝",
  correcteur: "✅",
  erreur: "⚠️",
  depense: "💲",
  conseiller: "👤",
  budget: "💲",
};

const $ = (id) => document.getElementById(id);
let choisi = null;
let statutChoisi = null;
let flux = null;

const statutAffiche = (dossier) => (dossier.valideeLe ? "validee" : dossier.statut);
function pastille(element, statut) {
  element.className = `pastille ${statut}`;
  element.textContent = STATUTS[statut] ?? statut;
}

async function api(chemin, options) {
  const reponse = await fetch(chemin, options);
  const corps = await reponse.json();
  if (!reponse.ok) throw new Error(corps.message ?? `Erreur ${reponse.status}`);
  return corps;
}

// La liste des dossiers, et leur statut
async function afficherListe() {
  const dossiers = await api("/api/reclamations");
  // Le dossier ouvert a changé d’état (sa session vient de s’ouvrir) : on le
  // réaffiche
  const ouvert = dossiers.find((dossier) => dossier.id === choisi);
  if (ouvert && ouvert.statut !== statutChoisi) return ouvrir(choisi);
  $("dossiers").replaceChildren(
    ...dossiers.map((dossier) => {
      const element = document.createElement("li");
      const bouton = document.createElement("button");
      bouton.className = dossier.id === choisi ? "choisi" : "";
      const ligne1 = document.createElement("span");
      ligne1.className = "ligne1";
      const statut = document.createElement("span");
      pastille(statut, statutAffiche(dossier));
      ligne1.append(dossier.id, statut);
      const ligne2 = document.createElement("span");
      ligne2.className = "ligne2";
      ligne2.textContent = `${dossier.nomClient} · ${dossier.boutique}${dossier.origine === "chat" ? " · chat" : ""}`;
      bouton.append(ligne1, ligne2);
      bouton.addEventListener("click", () => ouvrir(dossier.id));
      element.append(bouton);
      return element;
    }),
  );
}

// Le dossier choisi : sa fiche, puis l’enquête si la session existe, puis la
// décision quand elle est écrite
async function ouvrir(id) {
  if (choisi !== id) {
    flux?.close();
    flux = null;
    $("lignes").replaceChildren();
    $("accords").replaceChildren();
  }
  choisi = id;
  const dossier = await api(`/api/reclamations/${id}`);
  statutChoisi = dossier.statut;
  $("vide").hidden = true;
  $("dossier").hidden = false;
  $("titre").textContent = `Réclamation ${dossier.id}`;
  pastille($("statut"), statutAffiche(dossier));
  const infos = [
    ["Boutique", dossier.boutique],
    ["Client", dossier.nomClient],
    ["Commande", dossier.commande],
    ["Origine", dossier.origine === "chat" ? "Chat du site" : "Espace client"],
    ["Déposée le", new Date(dossier.deposeLe).toLocaleString("fr-FR", { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Paris" })],
  ];
  $("infos").replaceChildren(
    ...infos.flatMap(([nom, valeur]) => {
      const dt = document.createElement("dt");
      dt.textContent = nom;
      const dd = document.createElement("dd");
      dd.textContent = valeur;
      return [dt, dd];
    }),
  );
  $("message").textContent = dossier.message;
  $("pieces").textContent = dossier.pieces.length ? `Pièces : ${dossier.pieces.join(", ")}` : "";
  $("instruire").hidden = dossier.statut !== "a_instruire";
  $("instruire").disabled = false;
  $("enquete").hidden = dossier.statut === "a_instruire";
  if (dossier.statut !== "a_instruire" && !flux) suivre(id);
  afficherResultat(dossier);
  await afficherListe();
}

const euros = (centimes) => (centimes / 100).toLocaleString("fr-FR", { style: "currency", currency: "EUR" });

function afficherResultat(dossier) {
  $("resultat").hidden = !dossier.decision;
  $("rembourse").hidden = !dossier.remboursement;
  $("rembourse").textContent = dossier.remboursement
    ? `Remboursement de ${euros(dossier.remboursement.montant)} validé et enregistré dans le back-office.`
    : "";
  $("decision").textContent = dossier.decision ?? "";
  $("courrier").textContent = dossier.courrier ?? "";
  $("valider").hidden = Boolean(dossier.valideeLe) || dossier.statut !== "terminee";
  $("validee").hidden = !dossier.valideeLe;
  $("validee").textContent = dossier.valideeLe ? "Décision validée : la fiche est dans la mémoire du client." : "";
}

// Une ligne de l’enquête
function ajouterLigne({ genre, texte }) {
  const element = document.createElement("li");
  element.className = genre;
  const icone = document.createElement("span");
  icone.className = "icone";
  icone.textContent = ICONES[genre] ?? "•";
  const contenu = document.createElement("span");
  contenu.className = "texte";
  contenu.textContent = texte.trim();
  element.append(icone, contenu);
  $("lignes").append(element);
  element.scrollIntoView({ block: "nearest" });
}

// Un appel qui attend le conseiller : un remboursement à valider, ou un outil
// à accorder
function afficherCarte(carte) {
  if (document.getElementById(`carte-${carte.id}`)) return;
  const element = document.createElement("section");
  element.className = "carte";
  element.id = `carte-${carte.id}`;
  const titre = document.createElement("h3");
  const remboursement = carte.nom === "rembourser";
  titre.textContent = remboursement ? "Remboursement proposé par Iris Réclamations" : `Accord demandé : ${carte.nom}`;
  const detail = document.createElement("pre");
  detail.textContent = remboursement && carte.remboursement ? carte.remboursement : JSON.stringify(carte.entree, null, 2);
  element.append(titre, detail);
  if (carte.decision) {
    const details = document.createElement("details");
    const resume = document.createElement("summary");
    resume.textContent = "La décision proposée (decision.md)";
    const decision = document.createElement("pre");
    decision.textContent = carte.decision;
    details.append(resume, decision);
    element.append(details);
  }
  const boutons = document.createElement("div");
  boutons.className = "boutons";
  const oui = document.createElement("button");
  oui.className = "principal";
  oui.textContent = remboursement ? "Valider" : "Accorder";
  const non = document.createElement("button");
  non.className = "secondaire";
  non.textContent = "Refuser";
  const repondre = async (accord) => {
    oui.disabled = non.disabled = true;
    try {
      await api(`/api/reclamations/${choisi}/appels/${carte.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accord }),
      });
    } catch (erreur) {
      alert(erreur.message);
      oui.disabled = non.disabled = false;
    }
  };
  oui.addEventListener("click", () => repondre(true));
  non.addEventListener("click", () => repondre(false));
  boutons.append(oui, non);
  element.append(boutons);
  $("accords").append(element);
  element.scrollIntoView({ block: "nearest" });
}

// L’enquête en direct
function suivre(id) {
  const connexion = $("connexion");
  flux = new EventSource(`/api/reclamations/${id}/flux`);
  flux.addEventListener("open", () => {
    connexion.className = "connexion connecte";
    connexion.textContent = "Connecté";
  });
  flux.addEventListener("error", () => {
    connexion.className = "connexion reconnexion";
    connexion.textContent = "Reconnexion…";
  });
  // Le serveur ne connaît pas la dernière ligne reçue (il a redémarré) : il
  // renvoie tout, la page repart d’une enquête vide
  flux.addEventListener("reprise", () => $("lignes").replaceChildren());
  flux.addEventListener("ligne", (evenement) => ajouterLigne(JSON.parse(evenement.data)));
  flux.addEventListener("accord", (evenement) => afficherCarte(JSON.parse(evenement.data)));
  flux.addEventListener("accords", (evenement) => {
    $("accords").replaceChildren();
    for (const carte of JSON.parse(evenement.data).cartes) afficherCarte(carte);
  });
  flux.addEventListener("tranche", (evenement) => document.getElementById(`carte-${JSON.parse(evenement.data).id}`)?.remove());
  flux.addEventListener("etat", (evenement) => {
    const { statut } = JSON.parse(evenement.data);
    if (statut && statut !== "en_cours") void ouvrir(id);
  });
}

$("instruire").addEventListener("click", async () => {
  $("instruire").disabled = true;
  try {
    await api(`/api/reclamations/${choisi}/instruire`, { method: "POST" });
  } catch (erreur) {
    alert(erreur.message);
  }
  await ouvrir(choisi);
});

$("valider").addEventListener("click", async () => {
  $("valider").disabled = true;
  try {
    const validee = await api(`/api/reclamations/${choisi}/decision`, { method: "POST" });
    afficherResultat(validee);
    pastille($("statut"), statutAffiche(validee));
    await afficherListe();
  } catch (erreur) {
    alert(erreur.message);
  } finally {
    $("valider").disabled = false;
  }
});

// Le récapitulatif du matin : pour chaque boutique, ce qu’Iris en dit, puis
// les décisions de la nuit à valider, chacune ouvre son dossier
const element = (balise, classe, texte) => {
  const noeud = document.createElement(balise);
  if (classe) noeud.className = classe;
  if (texte !== undefined) noeud.textContent = texte;
  return noeud;
};
async function afficherRecapitulatif() {
  const reponse = await fetch("/api/recapitulatif");
  if (reponse.status !== 200) return;
  const { journee, boutiques } = await reponse.json();
  const date = new Date(`${journee}T12:00:00Z`).toLocaleDateString("fr-FR", { dateStyle: "full", timeZone: "Europe/Paris" });
  $("journee").textContent = `Réclamations déposées le ${date}`;
  $("boutiques").replaceChildren(
    ...boutiques.map(({ nom, dossiers, resume, tendances, aValider }) => {
      const bloc = element("article", "boutique");
      bloc.append(element("h2", "", `${nom} · ${dossiers} dossier${dossiers > 1 ? "s" : ""}`), element("p", "resume", resume));
      const liste = element("ul", "tendances");
      for (const tendance of tendances) liste.append(element("li", "", tendance));
      if (tendances.length) bloc.append(liste);
      const decisions = element("ul", "a-valider");
      for (const { dossier, verdict, motif } of aValider) {
        const bouton = element("button", "", "");
        bouton.append(element("span", "ligne1", dossier), element("span", "ligne2", `${verdict} · ${motif}`));
        bouton.addEventListener("click", () => ouvrir(dossier));
        const ligne = element("li");
        ligne.append(bouton);
        decisions.append(ligne);
      }
      bloc.append(decisions);
      return bloc;
    }),
  );
  $("recapitulatif").hidden = false;
}

await afficherRecapitulatif();
await afficherListe();
// Une réclamation ouverte par le chat apparaît sans recharger la page
setInterval(() => void afficherListe(), 5000);
