import { readFileSync } from "node:fs";

// Les mentions obligatoires d’une boutique, telles que son modèle les donne
// dans la Skill du courrier client : une ligne de liste chacune, sous
// « ## Mentions obligatoires ». Le code relit la même source que Claude.
export function mentionsObligatoires(boutique: string): string[] {
  const modele = readFileSync(`skills/courrier-client/modeles/${boutique}.md`, "utf8").replace(/\r\n/g, "\n");
  const section = modele.split("## Mentions obligatoires")[1]?.split("\n## ")[0] ?? "";
  return section
    .split("\n")
    .filter((ligne) => ligne.startsWith("- "))
    .map((ligne) => ligne.slice(2).trim());
}

// Une mention peut passer à la ligne, et l’apostrophe varier
const normaliser = (texte: string) => texte.replace(/'/g, "’").replace(/\s+/g, " ");

// Les mentions de la boutique absentes d’un courrier
export function mentionsManquantes(boutique: string, courrier: string): string[] {
  const texte = normaliser(courrier);
  return mentionsObligatoires(boutique).filter((mention) => !texte.includes(normaliser(mention)));
}
