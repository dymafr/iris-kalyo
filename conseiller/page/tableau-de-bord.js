// L’écran Tableau de bord : les indicateurs du mois, boutique par boutique, et
// les alertes que leurs seuils déclenchent (GET /api/tableau-de-bord). Les
// montants arrivent en centimes ; ?mois=2026-11 affiche un autre mois.

const $ = (id) => document.getElementById(id);
const dollars = (cents) => (cents === null ? "–" : `${(cents / 100).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`);
// Le coût d’une conversation tient en quelques dixièmes de centime : trois décimales
const fin = (cents) => (cents === null ? "–" : `${(cents / 100).toLocaleString("fr-FR", { minimumFractionDigits: 3, maximumFractionDigits: 3 })} $`);
const nombre = (valeur, decimales = 0) => valeur.toLocaleString("fr-FR", { maximumFractionDigits: decimales });

function cellule(ligne, contenu, classe = "") {
  const td = document.createElement("td");
  if (classe) td.className = classe;
  if (typeof contenu === "string") td.textContent = contenu;
  else td.append(contenu);
  ligne.append(td);
}

// La dépense contre l’attendu : une barre, pleine à 100 %
function jauge(depense, attendue) {
  const bloc = document.createElement("div");
  bloc.className = "jauge";
  const part = depense / attendue;
  const barre = document.createElement("span");
  barre.className = `barre${part >= 1 ? " depassee" : part >= 0.8 ? " proche" : ""}`;
  barre.style.width = `${Math.min(100, Math.round(100 * part))}%`;
  const fond = document.createElement("span");
  fond.className = "fond";
  fond.append(barre);
  const texte = document.createElement("span");
  texte.textContent = `${dollars(depense)} sur ${dollars(attendue)} (${Math.round(100 * part)} %)`;
  bloc.append(fond, texte);
  return bloc;
}

async function afficher() {
  const mois = new URLSearchParams(location.search).get("mois");
  const reponse = await fetch(`/api/tableau-de-bord${mois ? `?mois=${mois}` : ""}`);
  const tableau = await reponse.json();
  $("simulation").hidden = !tableau.simulation;
  const nom = new Date(`${tableau.mois}-15T12:00:00Z`).toLocaleDateString("fr-FR", { month: "long", year: "numeric", timeZone: "UTC" });
  $("mois").textContent = `Tableau de bord · ${nom}`;
  $("periode").textContent = `${nombre(tableau.joursEcoules, 1)} jours sur ${tableau.joursDuMois}`;

  $("alertes").replaceChildren(
    ...(tableau.alertes.length
      ? tableau.alertes.map((alerte) => {
          const p = document.createElement("p");
          p.className = `alerte-${alerte.regle}`;
          p.textContent = `${alerte.nom} : ${alerte.message}`;
          return p;
        })
      : [Object.assign(document.createElement("p"), { className: "aucune", textContent: "Aucune alerte." })]),
  );

  $("boutiques").replaceChildren(
    ...tableau.boutiques.map((b) => {
      const ligne = document.createElement("tr");
      const nomBoutique = document.createElement("th");
      nomBoutique.scope = "row";
      nomBoutique.textContent = b.nom;
      ligne.append(nomBoutique);
      cellule(ligne, nombre(b.conversations), "nombre");
      cellule(ligne, fin(b.coutParConversation), "nombre");
      cellule(ligne, b.evolution === null ? "–" : `${b.evolution > 0 ? "+" : ""}${b.evolution} %`, `nombre${b.evolution > 25 ? " hausse" : ""}`);
      cellule(ligne, `${b.reclamations}${b.reclamationsPour100 === null ? "" : ` (${nombre(b.reclamationsPour100, 1)} pour 100)`}`, "nombre");
      cellule(ligne, dollars(b.coutParReclamation === null ? null : Math.round(b.coutParReclamation)), "nombre");
      cellule(ligne, jauge(b.depense, b.attendue));
      cellule(ligne, dollars(b.projection), "nombre");
      return ligne;
    }),
  );
  const { executions, executionsEnEchec, sessions, sessionsEnEchec } = tableau.nuit;
  $("nuit").textContent = `Traitement de nuit : ${executions} exécution(s), ${executionsEnEchec} en échec ; ${sessions} session(s), ${sessionsEnEchec} en échec`;
}

afficher();
