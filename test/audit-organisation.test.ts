import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { demarrerFausseApiAdmin, type ScenarioAdmin } from "../src/fausse-api-admin.ts";
import { alertes, lireOrganisation, proprietaire, rapport, typeDeCle } from "../src/organisation.ts";

// L’audit de l’organisation contre une fausse Admin API : rien ne part chez
// Anthropic, et l’audit ne fait que lire
const JOUR = 24 * 3600 * 1000;
const dans = (jours: number) => new Date(Date.now() + jours * JOUR).toISOString();
const CLE_ADMIN = "sk-ant-admin01-factice";

const membre = (id: string, email: string, role: string) => ({ type: "user", id, email, name: email.split("@")[0], role, added_at: "2026-03-02T09:00:00Z" });
const cle = (id: string, name: string, principal: object | null, expires_at: string | null, scope: object = { type: "workspace", workspace_id: "wrkspc_kalyo" }, status = "active") => ({
  type: "api_key",
  id,
  name,
  principal,
  expires_at,
  scope,
  status,
  created_at: "2026-11-01T09:00:00Z",
  created_by: null,
  partial_key_hint: "sk-ant-api03-…abcd",
});

const scenario = (comptesDeService: ScenarioAdmin["comptesDeService"]): ScenarioAdmin => ({
  organisation: { id: "00000000-0000-4000-8000-000000000000", name: "Kalyo" },
  // Deux éléments par page : le SDK doit suivre les pages
  parPage: 2,
  membres: [
    membre("user_erwan", "erwan@kalyo.example", "admin"),
    membre("user_ines", "ines@kalyo.example", "admin"),
    membre("user_hugo", "hugo@kalyo.example", "admin"),
    membre("user_lea", "lea@kalyo.example", "developer"),
  ],
  invitations: [
    { type: "invite", id: "invite_1", email: "sami@kalyo.example", role: "developer", status: "pending", invited_at: "2026-12-01T09:00:00Z", expires_at: "2026-12-22T09:00:00Z", accepted_at: null, rbac_group_ids: [] },
    { type: "invite", id: "invite_2", email: "noe@kalyo.example", role: "user", status: "expired", invited_at: "2026-10-01T09:00:00Z", expires_at: "2026-10-22T09:00:00Z", accepted_at: null, rbac_group_ids: [] },
  ],
  espaces: [{ type: "workspace", id: "wrkspc_kalyo", name: "Kalyo Shop", archived_at: null, created_at: "2026-03-02T09:00:00Z", display_color: "#0b57d0", tags: {} }],
  membresDesEspaces: {
    wrkspc_kalyo: [
      { type: "workspace_member", user_id: "user_lea", workspace_id: "wrkspc_kalyo", workspace_role: "workspace_developer" },
      { type: "workspace_member", user_id: "user_erwan", workspace_id: "wrkspc_kalyo", workspace_role: "workspace_admin" },
    ],
  },
  cles: [
    cle("apikey_lea", "poste de Léa", { type: "user_actor", user_id: "user_lea" }, dans(60)),
    cle("apikey_partie", "poste de Marc", { type: "user_actor", user_id: "user_marc" }, dans(60)),
    cle("apikey_ancienne", "vps", null, null),
    cle("apikey_recepteur", "iris-recepteur", { type: "service_account_actor", service_account_id: "svac_recepteur" }, dans(7)),
    cle("apikey_ci", "iris-ci-secours", { type: "service_account_actor", service_account_id: "svac_ci" }, null, { type: "organization" }),
    cle("apikey_archivee", "ancien poste", { type: "user_actor", user_id: "user_lea" }, null, undefined, "archived"),
  ],
  comptesDeService,
});

describe("l’audit de l’organisation", () => {
  it("lit tout, page après page, avec la clé Admin en Bearer, et n’envoie que des GET", async () => {
    const api = await demarrerFausseApiAdmin(scenario("refuser"));
    try {
      const admin = new Anthropic({ baseURL: api.url, apiKey: CLE_ADMIN, maxRetries: 0 });
      const organisation = await lireOrganisation(admin);
      assert.equal(organisation.nom, "Kalyo");
      assert.equal(organisation.membres.length, 4);
      assert.equal(organisation.cles.length, 6);
      assert.equal(organisation.espaces[0]?.membres.length, 2);
      assert.deepEqual(new Set(api.requetes.map(({ methode }) => methode)), new Set(["GET"]));
      // Trois pages de clés, en suivant after_id
      assert.deepEqual(
        api.requetes.filter(({ chemin }) => chemin === "/v1/organizations/api_keys").map(({ parametres }) => parametres.after_id ?? null),
        [null, "apikey_partie", "apikey_recepteur"],
      );
      assert.equal(api.requetes[0]?.entetes.authorization, `Bearer ${CLE_ADMIN}`);
      assert.equal(api.requetes[0]?.entetes["x-api-key"], undefined);
    } finally {
      await api.fermer();
    }
  });

  it("une clé Admin ne lit pas les comptes de service : ils sont déduits de leurs clés", async () => {
    const api = await demarrerFausseApiAdmin(scenario("refuser"));
    try {
      const organisation = await lireOrganisation(new Anthropic({ baseURL: api.url, apiKey: CLE_ADMIN, maxRetries: 0 }));
      assert.deepEqual(organisation.comptesDeService.map(({ id }) => id), ["svac_recepteur", "svac_ci"]);
      assert.match(organisation.comptesDeServiceDeduits ?? "", /jeton OAuth org:admin/);
    } finally {
      await api.fermer();
    }
  });

  it("les alertes : trop d’admins, clé d’espace, clé d’un ancien membre, clé sans expiration, clé qui expire bientôt", async () => {
    const api = await demarrerFausseApiAdmin(
      scenario([
        { type: "service_account", id: "svac_recepteur", name: "iris-recepteur", organization_role: "developer", archived_at: null, description: null, created_at: "2026-12-01T09:00:00Z" },
        { type: "service_account", id: "svac_ci", name: "iris-ci", organization_role: "developer", archived_at: "2026-12-05T09:00:00Z", description: null, created_at: "2026-12-01T09:00:00Z" },
      ]),
    );
    try {
      const organisation = await lireOrganisation(new Anthropic({ baseURL: api.url, apiKey: CLE_ADMIN, maxRetries: 0 }));
      assert.equal(organisation.comptesDeServiceDeduits, undefined);
      const trouvees = alertes(organisation).map(({ niveau, quoi, pourquoi }) => `${niveau} · ${quoi} · ${pourquoi.split(" :")[0]}`);
      assert.deepEqual(trouvees, [
        "à traiter · 3 admins · 2 au plus",
        "à surveiller · invitation de sami@kalyo.example · en attente, rôle developer, expire le 22 déc. 2026",
        "à surveiller · invitation de noe@kalyo.example · expirée, à supprimer ou à renvoyer",
        "à traiter · clé « poste de Marc » · clé personnelle d’un compte qui n’est plus membre",
        "à traiter · clé « vps » · clé d’espace, l’ancienne forme",
        "à traiter · clé « vps » · sans expiration",
        `à surveiller · clé « iris-recepteur » · expire le ${new Date(dans(7)).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "medium" })}, dans moins de 14 jours`,
        "à traiter · clé « iris-ci-secours » · clé d’un compte de service archivé",
        "à traiter · clé « iris-ci-secours » · sans expiration",
      ]);
      const [lea, , ancienne, recepteur] = organisation.cles;
      assert.ok(lea && ancienne && recepteur);
      assert.equal(typeDeCle(lea), "personnelle");
      assert.equal(typeDeCle(ancienne), "espace (ancienne forme)");
      assert.equal(proprietaire(recepteur, organisation), "iris-recepteur");

      const texte = rapport(organisation).join("\n");
      assert.match(texte, /^Organisation Kalyo/);
      assert.match(texte, /^iris-recepteur\s+compte de service\s+espace Kalyo Shop\s+active/m);
      assert.match(texte, /^iris-ci-secours\s+compte de service\s+organisation\s+active\s+jamais\s+iris-ci$/m);
      assert.match(texte, /^poste de Marc .* user_marc \(plus membre\)$/m);
      assert.match(texte, /^lea@kalyo\.example\s+développeur$/m);
      assert.match(texte, /^Alertes : 6 à traiter, 3 à surveiller$/m);
      assert.doesNotMatch(texte, /ancien poste/);
    } finally {
      await api.fermer();
    }
  });

  it("npm run audit-organisation : code de sortie 1 s’il y a une alerte à traiter, et rien sans clé Admin", async () => {
    const api = await demarrerFausseApiAdmin(scenario("refuser"));
    const lancer = promisify(execFile);
    // Aucun identifiant du poste : ni clé de développeur, ni profil
    const env = { PATH: process.env.PATH, HOME: mkdtempSync(join(tmpdir(), "iris-audit-")), ANTHROPIC_CONFIG_DIR: mkdtempSync(join(tmpdir(), "iris-audit-config-")), ANTHROPIC_BASE_URL: api.url };
    try {
      const echec = await lancer("node_modules/.bin/tsx", ["src/audit-organisation.ts"], { env: { ...env, ANTHROPIC_ADMIN_KEY: CLE_ADMIN } }).catch((erreur) => erreur);
      assert.equal(echec.code, 1);
      assert.match(echec.stdout, /^Alertes : 5 à traiter, 3 à surveiller$/m);
      const json = await lancer("node_modules/.bin/tsx", ["src/audit-organisation.ts", "--json"], { env: { ...env, ANTHROPIC_ADMIN_KEY: CLE_ADMIN } }).catch((erreur) => erreur);
      assert.equal(JSON.parse(json.stdout).alertes.length, 8);
      const sansCle = await lancer("node_modules/.bin/tsx", ["src/audit-organisation.ts"], { env }).catch((erreur) => erreur);
      assert.equal(sansCle.code, 1);
      assert.match(sansCle.stderr, /ANTHROPIC_ADMIN_KEY manque/);
      assert.deepEqual(new Set(api.requetes.map(({ methode }) => methode)), new Set(["GET"]));
    } finally {
      await api.fermer();
    }
  });
});
