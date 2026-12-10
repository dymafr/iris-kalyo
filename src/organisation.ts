import Anthropic from "@anthropic-ai/sdk";
import type { APIKey } from "@anthropic-ai/sdk/resources/organization/api-keys";
import type { OrganizationInvite } from "@anthropic-ai/sdk/resources/organization/invites";
import type { ServiceAccount } from "@anthropic-ai/sdk/resources/organization/service-accounts/service-accounts";
import type { OrganizationUser } from "@anthropic-ai/sdk/resources/organization/users";
import type { Workspace, WorkspaceMember } from "@anthropic-ai/sdk/resources/organization/workspaces/workspaces";

// L’audit de l’organisation Anthropic de Kalyo, par l’Admin API
// (client.organization) : qui peut quoi, quelles clés existent, lesquelles
// n’expirent jamais ou survivraient au départ d’un développeur.
//
// LECTURE SEULE. L’audit n’envoie que des GET : il ne crée, ne modifie, ne
// désactive et ne supprime rien. Ce qu’il trouve se corrige à la main, dans
// la Console.

// La règle de Kalyo : deux admins au plus
export const ADMINS_MAX = 2;
// Une clé qui expire dans moins de 14 jours se prépare à tourner
export const JOURS_AVANT_EXPIRATION = 14;

export interface CompteDeService {
  id: string;
  nom: string;
  role?: string;
  archive?: boolean;
}

export interface Organisation {
  nom: string;
  id: string;
  membres: OrganizationUser[];
  invitations: OrganizationInvite[];
  espaces: { espace: Workspace; membres: WorkspaceMember[] }[];
  cles: APIKey[];
  comptesDeService: CompteDeService[];
  // Pourquoi la liste des comptes de service vient de leurs clés, quand l’API
  // a refusé de la donner
  comptesDeServiceDeduits?: string;
}

// Lit toute l’organisation. Chaque liste se lit en entier : le SDK suit les
// pages tout seul
export async function lireOrganisation(admin: Anthropic): Promise<Organisation> {
  const tout = async <T>(liste: AsyncIterable<T>) => {
    const lus: T[] = [];
    for await (const element of liste) lus.push(element);
    return lus;
  };
  const { name, id } = await admin.organization.retrieve();
  const membres = await tout(admin.organization.users.list());
  const invitations = await tout(admin.organization.invites.list());
  // L’espace par défaut n’a pas de liste de membres : chaque membre y a
  // accès selon son rôle d’organisation. On ne lit que les autres
  const espaces = [];
  for (const espace of await tout(admin.organization.workspaces.list())) {
    espaces.push({ espace, membres: await tout(admin.organization.workspaces.members.list(espace.id)) });
  }
  const cles = await tout(admin.organization.apiKeys.list());

  // Les comptes de service ne se lisent qu’avec un jeton OAuth org:admin : une
  // clé Admin est refusée (manage-claude/admin-api). Sans ce jeton, on les
  // déduit de leurs clés, sans leur nom
  let comptesDeService: CompteDeService[];
  let comptesDeServiceDeduits: string | undefined;
  try {
    const lus: ServiceAccount[] = await tout(admin.organization.serviceAccounts.list({ include_archived: true }));
    comptesDeService = lus.map((compte) => ({ id: compte.id, nom: compte.name, role: compte.organization_role, archive: Boolean(compte.archived_at) }));
  } catch (erreur) {
    if (!(erreur instanceof Anthropic.AuthenticationError || erreur instanceof Anthropic.PermissionDeniedError)) throw erreur;
    comptesDeServiceDeduits = "la liste des comptes de service demande un jeton OAuth org:admin, pas une clé Admin : ils sont déduits de leurs clés";
    const ids = new Set(cles.flatMap(({ principal }) => (principal?.type === "service_account_actor" ? [principal.service_account_id] : [])));
    comptesDeService = [...ids].map((compte) => ({ id: compte, nom: compte }));
  }
  return { nom: name, id, membres, invitations, espaces, cles, comptesDeService, comptesDeServiceDeduits };
}

export type Niveau = "à traiter" | "à surveiller";

export interface Alerte {
  niveau: Niveau;
  quoi: string;
  pourquoi: string;
}

// Le type d’une clé, lu sur ce qu’elle représente (principal)
export function typeDeCle(cle: Pick<APIKey, "principal">): "personnelle" | "compte de service" | "espace (ancienne forme)" {
  if (cle.principal?.type === "user_actor") return "personnelle";
  if (cle.principal?.type === "service_account_actor") return "compte de service";
  return "espace (ancienne forme)";
}

// À qui est une clé : l’e-mail du membre, le nom du compte de service, ou
// personne pour une clé d’espace
export function proprietaire(cle: Pick<APIKey, "principal">, organisation: Pick<Organisation, "membres" | "comptesDeService">): string {
  const principal = cle.principal;
  if (principal?.type === "user_actor") {
    return organisation.membres.find(({ id }) => id === principal.user_id)?.email ?? `${principal.user_id} (plus membre)`;
  }
  if (principal?.type === "service_account_actor") {
    return organisation.comptesDeService.find(({ id }) => id === principal.service_account_id)?.nom ?? principal.service_account_id;
  }
  return "personne";
}

// Une clé qui peut encore servir : active, ou désactivée (elle se réactive)
const vivante = (cle: Pick<APIKey, "status">) => cle.status === "active" || cle.status === "inactive";

// Ce qui ne respecte pas les règles de Kalyo, ou ce qu’il faut surveiller
export function alertes(organisation: Organisation, maintenant = new Date()): Alerte[] {
  const trouvees: Alerte[] = [];
  const admins = organisation.membres.filter(({ role }) => role === "admin");
  if (admins.length > ADMINS_MAX) {
    trouvees.push({ niveau: "à traiter", quoi: `${admins.length} admins`, pourquoi: `${ADMINS_MAX} au plus : ${admins.map(({ email }) => email).join(", ")}` });
  }
  for (const invitation of organisation.invitations) {
    if (invitation.status === "pending") trouvees.push({ niveau: "à surveiller", quoi: `invitation de ${invitation.email}`, pourquoi: `en attente, rôle ${invitation.role}, expire le ${jour(invitation.expires_at)}` });
    if (invitation.status === "expired") trouvees.push({ niveau: "à surveiller", quoi: `invitation de ${invitation.email}`, pourquoi: "expirée, à supprimer ou à renvoyer" });
  }
  const membres = new Set(organisation.membres.map(({ id }) => id));
  const archives = new Set(organisation.comptesDeService.filter(({ archive }) => archive).map(({ id }) => id));
  const limite = maintenant.getTime() + JOURS_AVANT_EXPIRATION * 24 * 3600 * 1000;
  for (const cle of organisation.cles.filter(vivante)) {
    const quoi = `clé « ${cle.name} »`;
    if (!cle.principal) trouvees.push({ niveau: "à traiter", quoi, pourquoi: "clé d’espace, l’ancienne forme : elle n’est à personne, la remplacer par une clé de compte de service" });
    if (cle.principal?.type === "user_actor" && !membres.has(cle.principal.user_id)) {
      trouvees.push({ niveau: "à traiter", quoi, pourquoi: "clé personnelle d’un compte qui n’est plus membre" });
    }
    if (cle.principal?.type === "service_account_actor" && archives.has(cle.principal.service_account_id)) {
      trouvees.push({ niveau: "à traiter", quoi, pourquoi: "clé d’un compte de service archivé" });
    }
    if (!cle.expires_at) trouvees.push({ niveau: "à traiter", quoi, pourquoi: "sans expiration" });
    else if (new Date(cle.expires_at).getTime() < limite) {
      trouvees.push({ niveau: "à surveiller", quoi, pourquoi: `expire le ${jour(cle.expires_at)}, dans moins de ${JOURS_AVANT_EXPIRATION} jours : préparer la suivante` });
    }
  }
  return trouvees;
}

const nombre = (n: number, un: string, plusieurs = `${un}s`) => `${n} ${n > 1 ? plusieurs : un}`;

const jour = (iso: string) => new Date(iso).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "medium" });

// Un tableau en texte : une colonne par en-tête, chacune à la largeur de sa
// plus longue valeur
export function tableau(entetes: string[], lignes: string[][]): string[] {
  const largeurs = entetes.map((entete, colonne) => Math.max(entete.length, ...lignes.map((ligne) => (ligne[colonne] ?? "").length)));
  const ecrire = (ligne: string[]) => ligne.map((valeur, colonne) => valeur.padEnd(largeurs[colonne] ?? 0)).join("  ").trimEnd();
  return [ecrire(entetes), ecrire(largeurs.map((largeur) => "-".repeat(largeur))), ...lignes.map(ecrire)];
}

const ROLES_D_ESPACE: Record<string, string> = {
  workspace_admin: "admin",
  workspace_developer: "développeur",
  workspace_restricted_developer: "développeur limité",
  workspace_user: "utilisateur",
  workspace_billing: "facturation",
};

// L’audit en texte : membres, invitations, espaces, clés, comptes de service,
// puis les alertes
export function rapport(organisation: Organisation, trouvees = alertes(organisation)): string[] {
  const nomEspace = (id: string) => organisation.espaces.find(({ espace }) => espace.id === id)?.espace.name ?? id;
  const portee = (cle: APIKey) => (cle.scope.type === "organization" ? "organisation" : `espace ${nomEspace(cle.scope.workspace_id)}`);
  const lignes = [`Organisation ${organisation.nom} (${organisation.id})`, ""];
  lignes.push(`Membres (${organisation.membres.length})`, ...tableau(["E-mail", "Rôle", "Depuis le"], organisation.membres.map((membre) => [membre.email, membre.role, jour(membre.added_at)])), "");
  if (organisation.invitations.length) {
    lignes.push(
      `Invitations (${organisation.invitations.length})`,
      ...tableau(["E-mail", "Rôle", "État", "Expire le"], organisation.invitations.map((invitation) => [invitation.email, invitation.role, invitation.status, jour(invitation.expires_at)])),
      "",
    );
  }
  for (const { espace, membres } of organisation.espaces) {
    const email = (id: string) => organisation.membres.find((membre) => membre.id === id)?.email ?? id;
    lignes.push(`Espace ${espace.name} (${espace.id}) : ${nombre(membres.length, "membre")}`);
    lignes.push(...tableau(["Membre", "Rôle dans l’espace"], membres.map((membre) => [email(membre.user_id), ROLES_D_ESPACE[membre.workspace_role] ?? membre.workspace_role])), "");
  }
  const cles = organisation.cles.filter(vivante);
  lignes.push(
    `Clés d’API (${nombre(cles.length, "active ou désactivée", "actives ou désactivées")}, ${nombre(organisation.cles.length - cles.length, "expirée ou archivée", "expirées ou archivées")})`,
    ...tableau(
      ["Nom", "Type", "Portée", "Statut", "Expire le", "Propriétaire"],
      cles.map((cle) => [cle.name, typeDeCle(cle), portee(cle), cle.status === "active" ? "active" : "désactivée", cle.expires_at ? jour(cle.expires_at) : "jamais", proprietaire(cle, organisation)]),
    ),
    "",
  );
  lignes.push(`Comptes de service (${organisation.comptesDeService.length})${organisation.comptesDeServiceDeduits ? ` : ${organisation.comptesDeServiceDeduits}` : ""}`);
  for (const compte of organisation.comptesDeService) {
    const sesCles = cles.filter(({ principal }) => principal?.type === "service_account_actor" && principal.service_account_id === compte.id);
    const expirations = sesCles.map((cle) => `${cle.name} ${cle.expires_at ? `jusqu’au ${jour(cle.expires_at)}` : "sans expiration"}`);
    lignes.push(`  ${compte.nom}${compte.role ? `, ${compte.role}` : ""}${compte.archive ? ", archivé" : ""} : ${expirations.join(" ; ") || "aucune clé"}`);
  }
  lignes.push("");
  const aTraiter = trouvees.filter(({ niveau }) => niveau === "à traiter").length;
  lignes.push(`Alertes : ${aTraiter} à traiter, ${trouvees.length - aTraiter} à surveiller`);
  for (const { niveau, quoi, pourquoi } of trouvees) lignes.push(`  [${niveau}] ${quoi} : ${pourquoi}`);
  return lignes;
}
