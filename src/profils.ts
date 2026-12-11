import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { chargerBoutique, listerBoutiques } from "./prompt.ts";

// Un profil utilisateur par boutique. Pour Anthropic, chaque boutique de Kalyo
// Shop est un client final : ses clients écrivent à Iris, mais toutes les
// requêtes partent de l’organisation de Kalyo. Avec un profil par boutique, et
// son ID (uprof_…) sur chaque requête faite pour elle, Anthropic distingue le
// trafic de chaque boutique : une restriction pour abus toucherait cette
// boutique seule, pas toute l’organisation. Le profil ne change ni la facture
// ni les prix ; il permet aussi un rapport d’usage par boutique.
//
// Une boutique est une entreprise : un seul profil pour elle, pas un par client
// (le pseudonyme du client part déjà dans metadata.user_id). L’ID est opaque :
// il ne dit rien de la boutique. On le crée une fois, à l’arrivée de la
// boutique sur Kalyo Shop, et on le garde : POST /v1/user_profiles n’est pas
// idempotent, chaque appel crée un nouveau profil.
//
// Les ID ne valent que dans l’organisation qui les a créés : ils vivent dans
// donnees/, exclu du dépôt, comme la base des conversations.

const fichierProfils = () => process.env.IRIS_PROFILS ?? "donnees/profils.json";

export type Profils = Record<string, string>; // boutique → uprof_…

export function lireProfils(): Profils {
  const fichier = fichierProfils();
  return existsSync(fichier) ? (JSON.parse(readFileSync(fichier, "utf8")) as Profils) : {};
}

// L’ID du profil de la boutique, ou undefined tant qu’il n’est pas créé : la
// requête part alors sans profil, comme avant
export function profilDe(boutique: string): string | undefined {
  return lireProfils()[boutique];
}

// Le champ à ajouter à une requête faite pour cette boutique. Le SDK le
// transforme en en-tête anthropic-user-profile-id.
export function avecProfil(boutique: string): { user_profile_id?: string } {
  const profil = profilDe(boutique);
  return profil ? { user_profile_id: profil } : {};
}

// Crée le profil des boutiques qui n’en ont pas encore. Seuls des détails
// sans donnée personnelle : la boutique est une entreprise, son nom et notre
// propre identifiant pour elle (reference_id). POST /v1/user_profiles n’est
// pas idempotent : chaque appel crée un profil, même avec un reference_id déjà
// pris. Avant de créer, on relit donc les profils de l’organisation, et une
// boutique qui en a déjà un le reprend. Rend les profils créés et repris.
export async function creerProfils(anthropic: Anthropic, boutiques: string[] = listerBoutiques()) {
  const profils = lireProfils();
  const manquantes = boutiques.filter((boutique) => !profils[boutique]);
  const resultat: { boutique: string; id: string; repris: boolean }[] = [];
  if (!manquantes.length) return resultat;

  // Les profils existants, du plus ancien au plus récent : une boutique qui en
  // aurait plusieurs reprend le premier créé
  const existants = new Map<string, string>();
  for await (const profil of anthropic.userProfiles.list({ order: "asc" })) {
    const reference = profil.external_user_details?.reference_id;
    if (reference && !existants.has(reference)) existants.set(reference, profil.id);
  }

  const fichier = fichierProfils();
  for (const boutique of manquantes) {
    let id = existants.get(boutique);
    const repris = Boolean(id);
    if (!id) {
      const profil = await anthropic.userProfiles.create({
        name: chargerBoutique(boutique).nom,
        external_user_details: { entity_type: "business", reference_id: boutique, account_status: "active" },
        metadata: { plateforme: "kalyo-shop" },
      });
      id = profil.id;
    }
    // Enregistré aussitôt : si la boutique suivante échoue, celle-ci n’est
    // pas recréée à la prochaine tentative
    profils[boutique] = id;
    mkdirSync(dirname(fichier), { recursive: true });
    writeFileSync(fichier, `${JSON.stringify(profils, null, 2)}\n`);
    resultat.push({ boutique, id, repris });
  }
  return resultat;
}
