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
  };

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
      <form class="iris-saisie">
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
  let enCours = null; // l’AbortController de la réponse en train d’arriver
  let charge = false;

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

  // Envoie un message et affiche la réponse au fil de l’eau (Server-Sent Events)
  async function envoyer(message) {
    ajouter("iris-bulle iris-de-client", message);
    const bulle = ajouter("iris-bulle iris-de-iris en-cours", "");
    enCours = new AbortController();
    basculer(true);
    try {
      const reponse = await fetch(`${api}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message }),
        signal: enCours.signal,
      });
      if (!reponse.ok) throw new Error(`HTTP ${reponse.status}`);
      const lecteur = reponse.body.pipeThrough(new TextDecoderStream()).getReader();
      let tampon = "";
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
          if (evenement === "suite" && donnees.type !== "reponse") {
            const note = document.createElement("div");
            note.className = "iris-transmise";
            note.textContent = "Demande transmise à un conseiller de la boutique";
            liste.insertBefore(note, bulle);
          }
          if (evenement === "texte") bulle.textContent += donnees.texte;
          if (evenement === "erreur") {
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
    envoyer(message);
  });
  champ.addEventListener("keydown", (evenement) => {
    if (evenement.key === "Enter" && !evenement.shiftKey) {
      evenement.preventDefault();
      formulaire.requestSubmit();
    }
  });
})();
