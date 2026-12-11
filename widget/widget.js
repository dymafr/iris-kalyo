// Le widget du chat d’Iris, à poser sur la page d’une boutique :
//   <script src="/widget.js" data-boutique="atelier-lumen" data-nom="Atelier Lumen" defer></script>
// Il est fourni avec le projet : la formation étudie le serveur, pas ce fichier.
(() => {
  const { boutique, nom } = document.currentScript.dataset;

  // Un identifiant de visiteur, gardé dans le navigateur : il désigne sa conversation
  const cle = `iris-client-${boutique}`;
  const client = localStorage.getItem(cle) ?? crypto.randomUUID();
  localStorage.setItem(cle, client);
  const api = `/api/boutiques/${boutique}/conversations/${client}`;

  const icone = {
    bulle: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/></svg>',
    envoyer: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 20.5 21 12 3 3.5v6.6l12 1.9-12 1.9z"/></svg>',
    arreter: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
    joindre: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21 11-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9"/></svg>',
  };
  // Une photo ou un PDF joint au message, 5 Mo au plus (la limite du serveur)
  const TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp", "application/pdf"];
  const TAILLE_MAX = 5 * 1024 * 1024;

  const racine = document.createElement("div");
  racine.className = "iris";
  racine.innerHTML = `
    <button class="iris-ouvrir" type="button">${icone.bulle}<span>Une question ? Iris vous répond</span></button>
    <section class="iris-panneau" aria-label="Chat du service client">
      <header class="iris-entete">
        <span class="iris-avatar">I</span>
        <div><strong>Iris</strong><small>Service client ${nom}</small></div>
        <button class="iris-fermer" type="button" aria-label="Fermer">×</button>
      </header>
      <div class="iris-messages" aria-live="polite"></div>
      <div class="iris-piece" hidden><span></span><button type="button" aria-label="Retirer la pièce jointe">×</button></div>
      <form class="iris-saisie">
        <label class="iris-joindre" title="Joindre une photo ou un PDF">${icone.joindre}<input type="file" accept="${TYPES.join(",")}" hidden></label>
        <textarea rows="1" placeholder="Écrivez votre message…" aria-label="Votre message"></textarea>
        <button class="iris-envoyer" type="submit" aria-label="Envoyer">${icone.envoyer}</button>
      </form>
      <div class="iris-mention">Réponses rédigées par une IA · Kalyo Shop</div>
    </section>`;
  document.body.append(racine);

  const liste = racine.querySelector(".iris-messages");
  const formulaire = racine.querySelector(".iris-saisie");
  const champ = racine.querySelector("textarea");
  const bouton = racine.querySelector(".iris-envoyer");
  const selecteur = racine.querySelector('input[type="file"]');
  const apercu = racine.querySelector(".iris-piece");
  let enCours = null; // l’AbortController de la réponse en train d’arriver
  let charge = false;
  let fichier = null; // la pièce jointe choisie, envoyée avec le prochain message

  function ajouter(classe, texte) {
    const element = document.createElement("div");
    element.className = classe;
    element.textContent = texte;
    liste.append(element);
    liste.scrollTop = liste.scrollHeight;
    return element;
  }

  // À la première ouverture : la conversation enregistrée côté serveur
  async function charger() {
    if (charge) return;
    charge = true;
    ajouter("iris-bulle iris-de-iris iris-accueil", "Bonjour, je suis Iris, l’assistante du service client. Comment puis-je vous aider ?");
    const reponse = await fetch(api);
    if (!reponse.ok) return;
    for (const message of await reponse.json()) {
      ajouter(`iris-bulle iris-de-${message.role === "user" ? "client" : "iris"}`, message.content);
    }
  }

  function basculer(attente) {
    bouton.innerHTML = attente ? icone.arreter : icone.envoyer;
    bouton.setAttribute("aria-label", attente ? "Arrêter la réponse" : "Envoyer");
    bouton.type = attente ? "button" : "submit";
  }

  function choisir(choisi) {
    fichier = choisi;
    selecteur.value = "";
    apercu.hidden = !fichier;
    apercu.querySelector("span").textContent = fichier?.name ?? "";
  }

  // La bulle du client montre la photo jointe, ou le nom du PDF
  function bulleClient(message, piece) {
    const bulle = ajouter("iris-bulle iris-de-client", message);
    if (!piece) return;
    const vignette = document.createElement(piece.type.startsWith("image/") ? "img" : "span");
    if (vignette.tagName === "IMG") vignette.src = URL.createObjectURL(piece);
    else vignette.textContent = `PDF · ${piece.name}`;
    vignette.className = "iris-vignette";
    bulle.prepend(vignette);
    liste.scrollTop = liste.scrollHeight;
  }

  // Après un passage cité : le numéro de ses sources dans le texte, et chaque
  // nouvelle source dans la liste qui suit la bulle
  function citer(bulle, sources) {
    const renvoi = document.createElement("sup");
    renvoi.className = "iris-renvoi";
    renvoi.textContent = sources.map((source) => source.numero).join(",");
    bulle.append(renvoi);
    let notes = bulle.nextElementSibling;
    if (!notes?.classList.contains("iris-sources")) {
      notes = document.createElement("ol");
      notes.className = "iris-sources";
      bulle.after(notes);
    }
    for (const { numero, document: titre, page, extrait } of sources) {
      if (notes.querySelector(`[value="${numero}"]`)) continue;
      const element = document.createElement("li");
      element.value = numero;
      const nom = document.createElement("strong");
      nom.textContent = page ? `${titre}, page ${page}` : titre;
      const cite = document.createElement("q");
      cite.textContent = extrait;
      element.append(nom, cite);
      notes.append(element);
    }
  }

  // La carte d’une réclamation ouverte par le chat : son numéro et son statut,
  // relu toutes les 15 secondes tant que la décision n’est pas prise
  function carteReclamation(id) {
    const carte = document.createElement("div");
    carte.className = "iris-reclamation";
    const titre = document.createElement("strong");
    titre.textContent = `Réclamation ${id} ouverte`;
    const statut = document.createElement("span");
    statut.textContent = "Ouverte, en attente d’instruction";
    carte.append(titre, statut);
    const relire = async () => {
      try {
        const reponse = await fetch(`${api}/reclamations/${id}`);
        if (reponse.ok) statut.textContent = (await reponse.json()).statut;
      } catch {
        // Le statut se relira au prochain tour
      }
      if (!statut.textContent.startsWith("Décision prise")) setTimeout(relire, 15_000);
    };
    relire();
    return carte;
  }

  // Envoie un message et affiche la réponse au fil de l’eau (Server-Sent Events)
  async function envoyer(message, piece) {
    bulleClient(message, piece);
    const bulle = ajouter("iris-bulle iris-de-iris en-cours", "");
    enCours = new AbortController();
    basculer(true);
    try {
      // Le fichier voyage en base64, dans le corps JSON
      const corps = { message };
      if (piece) {
        const donnees = new Uint8Array(await piece.arrayBuffer()).toBase64();
        corps.piece = { nom: piece.name, type: piece.type, donnees };
      }
      const reponse = await fetch(`${api}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(corps),
        signal: enCours.signal,
      });
      // Trop de messages, ou un message trop long pour la boutique : le
      // serveur dit quoi faire
      if (reponse.status === 429 || reponse.status === 413) {
        bulle.textContent = (await reponse.json()).message;
        bulle.classList.add("iris-erreur");
        return;
      }
      if (!reponse.ok) throw new Error(`HTTP ${reponse.status}`);
      const lecteur = reponse.body.pipeThrough(new TextDecoderStream()).getReader();
      let tampon = "";
      let attente = null;
      for (;;) {
        const { value, done } = await lecteur.read();
        if (done) break;
        tampon += value;
        // Un événement se termine par une ligne vide
        let fin;
        while ((fin = tampon.indexOf("\n\n")) !== -1) {
          const bloc = tampon.slice(0, fin);
          tampon = tampon.slice(fin + 2);
          const evenement = /^event: (.*)$/m.exec(bloc)?.[1];
          const donnees = JSON.parse(/^data: (.*)$/m.exec(bloc)?.[1] ?? "{}");
          // La suite décidée par le serveur arrive avant le premier mot
          if (evenement === "suite" && donnees.type === "conseiller") {
            const note = document.createElement("div");
            note.className = "iris-transmise";
            note.textContent = "Demande transmise à un conseiller de la boutique";
            liste.insertBefore(note, bulle);
          }
          // Une réclamation ouverte : sa carte, avec son statut
          if (evenement === "suite" && donnees.type === "reclamation") liste.insertBefore(carteReclamation(donnees.reclamation), bulle);
          // Un outil d’Iris : une ligne d’attente à son début, cochée à sa fin
          if (evenement === "outil" && donnees.etat === "debut") {
            const ligne = document.createElement("div");
            ligne.className = "iris-outil";
            ligne.id = donnees.id;
            ligne.textContent = donnees.libelle;
            liste.insertBefore(ligne, bulle);
          }
          if (evenement === "outil" && donnees.etat === "fin") document.getElementById(donnees.id)?.classList.add("fini");
          // Le client attend son tour : sa place dans la file, jusqu’au premier mot
          if (evenement === "attente") {
            attente ??= liste.insertBefore(Object.assign(document.createElement("div"), { className: "iris-note" }), bulle);
            attente.textContent = donnees.position === 1 ? "C’est bientôt à vous" : `Vous êtes ${donnees.position}e dans la file d’attente`;
          }
          if (evenement !== "attente" && attente) {
            attente.remove();
            attente = null;
          }
          if (evenement === "texte") bulle.append(donnees.texte);
          // Le service est saturé : le message de secours remplace le texte déjà reçu
          if (evenement === "secours") bulle.textContent = donnees.message;
          if (evenement === "fin" && donnees.stop_reason === "max_tokens") ajouter("iris-note", "Réponse coupée");
          if (evenement === "sources") citer(bulle, donnees.sources);
          // Une erreur, ou un refus : le message remplace le texte déjà reçu
          if (evenement === "erreur" || evenement === "refus") {
            bulle.textContent = donnees.message;
            bulle.classList.add("iris-erreur");
          }
        }
        liste.scrollTop = liste.scrollHeight;
      }
    } catch (erreur) {
      if (erreur.name === "AbortError") {
        ajouter("iris-note", "Réponse interrompue");
      } else {
        bulle.textContent = "Le chat est indisponible pour le moment.";
        bulle.classList.add("iris-erreur");
      }
    } finally {
      bulle.classList.remove("en-cours");
      if (!bulle.textContent) bulle.remove();
      enCours = null;
      basculer(false);
      champ.focus();
    }
  }

  racine.querySelector(".iris-ouvrir").addEventListener("click", () => {
    racine.classList.add("ouvert");
    champ.focus();
    charger();
  });
  racine.querySelector(".iris-fermer").addEventListener("click", () => racine.classList.remove("ouvert"));

  // Pendant une réponse, le bouton d’envoi devient « Arrêter »
  bouton.addEventListener("click", () => enCours?.abort());
  formulaire.addEventListener("submit", (evenement) => {
    evenement.preventDefault();
    const message = champ.value.trim();
    if (!message || enCours) return;
    champ.value = "";
    envoyer(message, fichier);
    choisir(null);
  });
  selecteur.addEventListener("change", () => {
    const choisi = selecteur.files[0];
    if (!choisi) return;
    if (!TYPES.includes(choisi.type) || choisi.size > TAILLE_MAX) {
      ajouter("iris-note", "Joignez une photo (JPEG, PNG, GIF, WebP) ou un PDF de 5 Mo au plus.");
      selecteur.value = "";
      return;
    }
    choisir(choisi);
    champ.focus();
  });
  apercu.querySelector("button").addEventListener("click", () => choisir(null));
  champ.addEventListener("keydown", (evenement) => {
    if (evenement.key === "Enter" && !evenement.shiftKey) {
      evenement.preventDefault();
      formulaire.requestSubmit();
    }
  });
})();
