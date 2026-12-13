import { decrireMesure, type Indicateur, LIBELLES } from "./criteres.ts";
import { enDollars, enSecondes, type Resultat } from "./resultats.ts";

// Comparer deux passages du banc, côte à côte : ce qui change dans leur
// configuration, leurs indicateurs, et les cas qui changent de camp. Un
// passage ne vaut que contre un autre, fait sur le même jeu, avec un seul
// réglage changé : sinon, on ne sait pas lequel a produit l’écart.

// Ce qui ne compte pas comme un réglage : le moment du passage, le chemin du
// prompt (son empreinte dit s’il a changé), le jeu (il a son avertissement) et
// le commit, qui change à chaque modification du projet : le résultat le garde.
// Quelques cas choisis (--seulement) ne sont pas un réglage non plus : ils
// changent les cas mesurés, comme le jeu, et ont leur avertissement. Le passage
// dont un résultat rejugé reprend les réponses (rejugeDe) non plus : ce qui les
// distingue, le modèle ou l’effort des réponses, apparaît déjà
const HORS_REGLAGES = new Set(["date", "promptTri", "jeu", "commit", "seulement", "rejugeDe"]);

export interface Comparaison {
  type: Resultat["type"];
  reglages: { cle: string; a: unknown; b: unknown }[];
  avertissements: string[];
  indicateurs: { indicateur: Indicateur; a: number | null; b: number | null }[];
  gagnes: { id: string; ecarts: string[] }[]; // ✗ en A, ✓ en B : les écarts qu’avait A
  perdus: { id: string; ecarts: string[] }[]; // ✓ en A, ✗ en B : les écarts de B
  cout: { a: number; b: number };
  duree: { a: number; b: number };
}

export function comparer(a: Resultat, b: Resultat): Comparaison {
  if (a.type !== b.type) throw new Error(`On ne compare pas des ${a.type} à des ${b.type}`);
  const cles = [...new Set([...Object.keys(a.configuration), ...Object.keys(b.configuration)])];
  const reglages = cles
    .filter((cle) => !HORS_REGLAGES.has(cle) && a.configuration[cle] !== b.configuration[cle])
    .map((cle) => ({ cle, a: a.configuration[cle] ?? null, b: b.configuration[cle] ?? null }));

  const avertissements: string[] = [];
  if (a.configuration.jeu !== b.configuration.jeu) {
    avertissements.push(`Les jeux diffèrent (${a.configuration.jeu}, ${b.configuration.jeu}) : les indicateurs ne portent pas sur les mêmes cas.`);
  }
  if ((a.configuration.seulement ?? null) !== (b.configuration.seulement ?? null)) {
    avertissements.push("Les cas mesurés diffèrent (--seulement) : les indicateurs ne portent pas sur les mêmes cas.");
  }
  if (reglages.length > 1) {
    avertissements.push(`${reglages.length} réglages changent à la fois : un changement à la fois, pour savoir lequel produit l’écart.`);
  }

  const indicateurs = [...new Set([...Object.keys(a.indicateurs), ...Object.keys(b.indicateurs)])]
    .map((indicateur) => ({ indicateur: indicateur as Indicateur, a: a.indicateurs[indicateur as Indicateur] ?? null, b: b.indicateurs[indicateur as Indicateur] ?? null }))
    .filter(({ a: mesureA, b: mesureB }) => mesureA !== null || mesureB !== null);

  // Les cas présents dans les deux passages, par leur id
  const casDeA = new Map(a.cas.map((cas) => [cas.id, cas]));
  const gagnes: Comparaison["gagnes"] = [];
  const perdus: Comparaison["perdus"] = [];
  for (const casB of b.cas) {
    const casA = casDeA.get(casB.id);
    if (!casA || casA.conforme === casB.conforme) continue;
    if (casB.conforme) gagnes.push({ id: casB.id, ecarts: casA.ecarts });
    else perdus.push({ id: casB.id, ecarts: casB.ecarts });
  }

  const somme = (resultat: Resultat) => resultat.cas.reduce((total, { cout }) => total + cout, 0);
  const moyenne = (resultat: Resultat) => (resultat.cas.length ? resultat.cas.reduce((total, { duree }) => total + duree, 0) / resultat.cas.length : 0);
  return {
    type: a.type,
    reglages,
    avertissements,
    indicateurs,
    gagnes,
    perdus,
    cout: { a: somme(a), b: somme(b) },
    duree: { a: moyenne(a), b: moyenne(b) },
  };
}

// L’écart entre deux mesures : en points pour une part, en nombre pour un compte
function ecart(indicateur: Indicateur, a: number | null, b: number | null): string {
  if (a === null || b === null) return "";
  const difference = indicateur === "urgenceHauteManquee" ? b - a : Math.round(b * 100) - Math.round(a * 100);
  const signe = difference > 0 ? "+" : "";
  return difference === 0 ? "=" : `${signe}${difference}${indicateur === "urgenceHauteManquee" ? "" : " pt"}`;
}

export function resumeDeLaComparaison(comparaison: Comparaison, noms: { a: string; b: string }): string {
  const lignes: string[] = [`A : ${noms.a}`, `B : ${noms.b}`, ""];
  // Sur deux jeux différents, l’écart n’est pas que du bruit : l’avertissement le dit
  const sansReglage = comparaison.avertissements.length ? "Aucun réglage ne change." : "Aucun réglage ne change : l’écart est le bruit du modèle.";
  lignes.push(comparaison.reglages.length ? "Ce qui change :" : sansReglage);
  for (const { cle, a, b } of comparaison.reglages) lignes.push(`  ${cle} : ${String(a)} → ${String(b)}`);
  for (const avertissement of comparaison.avertissements) lignes.push(`⚠ ${avertissement}`);

  lignes.push("", `${"".padEnd(44)}${"A".padStart(10)}${"B".padStart(10)}   écart`);
  for (const { indicateur, a, b } of comparaison.indicateurs) {
    const mesure = (valeur: number | null) => (valeur === null ? "-" : decrireMesure(indicateur, valeur));
    lignes.push(`${LIBELLES[indicateur].padEnd(44)}${mesure(a).padStart(10)}${mesure(b).padStart(10)}   ${ecart(indicateur, a, b)}`);
  }
  lignes.push(`${"Coût".padEnd(44)}${enDollars(comparaison.cout.a).padStart(10)}${enDollars(comparaison.cout.b).padStart(10)}`);
  lignes.push(`${"Temps moyen d’un cas".padEnd(44)}${enSecondes(comparaison.duree.a).padStart(10)}${enSecondes(comparaison.duree.b).padStart(10)}`);

  if (comparaison.gagnes.length) {
    lignes.push("", "Cas gagnés (✗ → ✓) :");
    for (const { id, ecarts } of comparaison.gagnes) lignes.push(`  ${id}  (avant : ${ecarts.join(", ")})`);
  }
  if (comparaison.perdus.length) {
    lignes.push("", "Cas perdus (✓ → ✗) :");
    for (const { id, ecarts } of comparaison.perdus) lignes.push(`  ${id}  (après : ${ecarts.join(", ")})`);
  }
  lignes.push("", conclusion(comparaison));
  return lignes.join("\n");
}

// Une ligne factuelle : ce que B gagne et perd, sans juger s’il faut le garder
export function conclusion({ gagnes, perdus }: Comparaison): string {
  const cas = (nombre: number) => `${nombre} cas`;
  if (!gagnes.length && !perdus.length) return "Conclusion : aucun cas ne change de camp.";
  return `Conclusion : B gagne ${cas(gagnes.length)} et en perd ${cas(perdus.length)}.`;
}

// Le bruit de plusieurs passages faits avec les mêmes réglages : les cas qui
// ne donnent pas le même résultat d’un passage à l’autre
export function casInstables(passages: Resultat[]): { id: string; conformes: number; passages: number }[] {
  const parCas = new Map<string, boolean[]>();
  for (const passage of passages) {
    for (const { id, conforme } of passage.cas) parCas.set(id, [...(parCas.get(id) ?? []), conforme]);
  }
  return [...parCas]
    .filter(([, resultats]) => new Set(resultats).size > 1)
    .map(([id, resultats]) => ({ id, conformes: resultats.filter(Boolean).length, passages: resultats.length }));
}
