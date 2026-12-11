import { readFileSync } from "node:fs";
import type { Boutique } from "./boutiques.ts";

// La configuration d’une boutique vit dans src/boutiques.ts (schéma complet,
// chargement validé) ; ces trois noms restent importables d’ici
export { type Boutique, chargerBoutique, listerBoutiques } from "./boutiques.ts";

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
