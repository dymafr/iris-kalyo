import { readdirSync, readFileSync } from "node:fs";

// La configuration d’une boutique, dans boutiques/<slug>.json
export interface Boutique {
  nom: string;
  activite: string;
  ton: string;
  tutoiement: boolean;
  livraison: string;
  retours: string;
  horsPerimetre: string[];
  // Des échanges modèles : un message de client et la réponse attendue d’Iris
  exemples: { client: string; iris: string }[];
}

// Les slugs des boutiques, tirés des fichiers de configuration de boutiques/
// (chaque boutique a aussi un dossier, pour ses documents)
export function listerBoutiques(): string[] {
  return readdirSync("boutiques")
    .filter((fichier) => fichier.endsWith(".json"))
    .map((fichier) => fichier.replace(".json", ""));
}

export function chargerBoutique(slug: string): Boutique {
  const slugs = listerBoutiques();
  if (!slugs.includes(slug)) {
    throw new Error(`Boutique inconnue : ${slug}. Boutiques disponibles : ${slugs.join(", ")}`);
  }
  return JSON.parse(readFileSync(`boutiques/${slug}.json`, "utf8")) as Boutique;
}

// Remplace chaque {{variable}} du gabarit par sa valeur
export function remplirGabarit(gabarit: string, variables: Record<string, string>): string {
  return gabarit.replace(/\{\{(\w+)\}\}/g, (_balise, nom: string) => {
    const valeur = variables[nom];
    if (valeur === undefined) {
      throw new Error(`Variable sans valeur dans le gabarit : {{${nom}}}`);
    }
    return valeur;
  });
}

// Le prompt système d’Iris pour une boutique : le gabarit rempli avec sa configuration
export function construirePromptSysteme(boutique: Boutique): string {
  const gabarit = readFileSync("prompts/systeme.md", "utf8");
  return remplirGabarit(gabarit, {
    nom: boutique.nom,
    activite: boutique.activite,
    ton: boutique.ton,
    adresse: boutique.tutoiement ? "en tutoyant le client" : "en vouvoyant le client",
    livraison: boutique.livraison,
    retours: boutique.retours,
    horsPerimetre: boutique.horsPerimetre.map((sujet) => `- ${sujet}`).join("\n"),
    // Chaque exemple dans sa balise, le message du client et la réponse d’Iris séparés
    exemples: boutique.exemples
      .map(
        (exemple) =>
          `<exemple>\n<client>${exemple.client}</client>\n<iris>${exemple.iris}</iris>\n</exemple>`,
      )
      .join("\n"),
  });
}
