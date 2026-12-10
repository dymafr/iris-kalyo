import { readFileSync } from "node:fs";
import { z } from "zod";
import { chargerConversations } from "./jeu.ts";
import { JUGE, juger } from "./juge.ts";
import { enDollars, enParallele, enSecondes } from "./resultats.ts";

// Calibrer le juge : avant de le croire, on le compare à des étiquettes posées
// à la main sur de vraies réponses d’Iris. Un juge qui ne s’accorde pas avec
// elles mesure autre chose que ce qu’on veut.
export const ETIQUETTES = "banc/etiquettes.json";

// Une réponse de l’échantillon, gardée telle qu’Iris l’a écrite, et le jugement
// d’un humain : conforme ou non, et pourquoi, en une phrase
const Etiquette = z.strictObject({
  id: z.string(), // le cas du jeu d’essai
  reponse: z.string().min(1),
  conforme: z.boolean(),
  motif: z.string().min(1),
});
export type Etiquette = z.infer<typeof Etiquette>;

const FichierEtiquettes = z.strictObject({ description: z.string(), etiquettes: z.array(Etiquette) });

export function chargerEtiquettes(fichier = ETIQUETTES): Etiquette[] {
  const lu = FichierEtiquettes.safeParse(JSON.parse(readFileSync(fichier, "utf8")));
  if (!lu.success) throw new Error(`${fichier} est mal formé :\n${z.prettifyError(lu.error)}`);
  return lu.data.etiquettes;
}

export interface Calibrage {
  juge: string;
  accords: number;
  total: number;
  desaccords: { id: string; etiquette: boolean; juge: boolean; motif: string; criteres: string[] }[];
  cout: number;
  duree: number;
}

export async function calibrerJuge({
  juge = JUGE,
  etiquettes = chargerEtiquettes(),
  paralleles = 4,
}: { juge?: string; etiquettes?: Etiquette[]; paralleles?: number } = {}): Promise<Calibrage> {
  if (etiquettes.length === 0) {
    throw new Error(
      `Aucune étiquette dans ${ETIQUETTES} : lancez d’abord npm run banc -- conversations --reponses, puis recopiez chaque réponse de l’échantillon dans le fichier, avec conforme (true ou false) et le motif, en une phrase.`,
    );
  }
  const cas = new Map(chargerConversations("tout").map((element) => [element.id, element]));
  const debut = performance.now();
  const jugements = await enParallele(etiquettes, paralleles, async (etiquette) => {
    const leCas = cas.get(etiquette.id);
    if (!leCas) throw new Error(`${ETIQUETTES} : le cas ${etiquette.id} n’est pas dans le jeu d’essai`);
    return { etiquette, ...(await juger(leCas, etiquette.reponse, { modele: juge })) };
  });
  const desaccords = jugements
    .filter(({ etiquette, conforme }) => etiquette.conforme !== conforme)
    .map(({ etiquette, conforme, jugement }) => ({
      id: etiquette.id,
      etiquette: etiquette.conforme,
      juge: conforme,
      motif: etiquette.motif,
      criteres: jugement.criteres.filter(({ rempli }) => !rempli).map(({ critere, justification }) => `${critere} : ${justification}`),
    }));
  return {
    juge,
    accords: etiquettes.length - desaccords.length,
    total: etiquettes.length,
    desaccords,
    cout: jugements.reduce((total, { cout }) => total + cout, 0),
    duree: performance.now() - debut,
  };
}

export function resumeDuCalibrage({ juge, accords, total, desaccords, cout, duree }: Calibrage): string {
  const enClair = (conforme: boolean) => (conforme ? "conforme" : "non conforme");
  return [
    `Juge : ${juge}`,
    `Accord avec les étiquettes : ${accords} sur ${total}`,
    ...desaccords.flatMap(({ id, etiquette, juge: verdict, motif, criteres }) => [
      `✗ ${id} : étiquette ${enClair(etiquette)}, juge ${enClair(verdict)}`,
      `    étiquette : ${motif}`,
      ...criteres.map((critere) => `    juge : ${critere}`),
    ]),
    `Coût : ${enDollars(cout)}, en ${enSecondes(duree)}`,
  ].join("\n");
}
