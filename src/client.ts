import Anthropic, { type ClientOptions } from "@anthropic-ai/sdk";
import { oidcFederationProvider } from "@anthropic-ai/sdk/lib/credentials/oidc-federation";
import type { IdentityTokenProvider } from "@anthropic-ai/sdk/lib/credentials/types";
import { clientComplet, PLATEFORMES, plateformeDemandee } from "./plateformes.ts";

// Le client d’Iris, pour tout le code (les tests gardent leurs clients
// factices). Il choisit l’identité selon l’endroit où le code tourne :
//
//   - dans GitHub Actions (ACTIONS_ID_TOKEN_REQUEST_URL), avec les variables de
//     fédération : une identité fédérée, sans clé. GitHub donne au job un jeton
//     d’identité (un JWT), qu’Anthropic échange contre un jeton court du
//     compte de service que la règle désigne ;
//   - partout ailleurs : new Anthropic(options), la chaîne par défaut du SDK
//     (ANTHROPIC_API_KEY sur un poste ou sur le VPS, les variables de
//     fédération si un autre hôte les fournit avec un fichier de jeton, sinon
//     le profil de ant auth login).
//
// IRIS_PLATEFORME choisit le cloud qui sert Iris (anthropic par défaut ; voir
// src/plateformes.ts). Seuls les clients qui ont toute la surface du client
// d’Anthropic sont acceptés : Claude Platform on AWS (aws) et Google Cloud géré
// par Anthropic (google-cloud). Les autres n’ont pas les fichiers, les agents
// gérés ou les lots qu’attend le code d’Iris.
//
// Une clé et la fédération ensemble : refusé. Le SDK prendrait la clé sans
// rien dire (« Credential precedence » : ANTHROPIC_API_KEY passe avant la
// fédération).

// L’audience que la règle de fédération attend dans le jeton de GitHub
export const AUDIENCE = "https://api.anthropic.com";

type Env = Record<string, string | undefined>;
const lire = (env: Env, nom: string) => env[nom]?.trim() || undefined;

// Les options qui donnent déjà un identifiant : le code l’a choisi, il passe
// avant tout le reste (les clients des fausses API, par exemple)
const IDENTIFIANTS = ["apiKey", "authToken", "credentials", "config", "profile"] as const;
const identifiantDonne = (options: ClientOptions) => IDENTIFIANTS.some((option) => options[option] != null);

// Les variables de fédération : la règle et l’organisation suffisent à dire
// qu’on veut une identité fédérée
export const federationDemandee = (env: Env = process.env) => Boolean(lire(env, "ANTHROPIC_FEDERATION_RULE_ID") && lire(env, "ANTHROPIC_ORGANIZATION_ID"));
export const dansGitHubActions = (env: Env = process.env) => Boolean(lire(env, "ACTIONS_ID_TOKEN_REQUEST_URL"));

// Un jeton d’identité neuf, demandé à GitHub à chaque échange. Il dure
// environ cinq minutes, et Anthropic n’accepte chaque jeton (son jti) qu’une
// seule fois : en garder un pour le prochain échange le ferait refuser
export function jetonGitHub(env: Env = process.env, requete: typeof fetch = fetch): IdentityTokenProvider {
  return async () => {
    const adresse = new URL(lire(env, "ACTIONS_ID_TOKEN_REQUEST_URL") ?? "");
    adresse.searchParams.set("audience", AUDIENCE);
    const reponse = await requete(adresse, { headers: { authorization: `Bearer ${lire(env, "ACTIONS_ID_TOKEN_REQUEST_TOKEN") ?? ""}` } });
    if (!reponse.ok) throw new Error(`GitHub n’a pas donné de jeton d’identité (${reponse.status}) : le job a-t-il la permission id-token: write ?`);
    const { value } = (await reponse.json()) as { value?: string };
    if (!value) throw new Error("GitHub a rendu un jeton d’identité vide");
    return value;
  };
}

export function creerClient(options: ClientOptions = {}, env: Env = process.env): Anthropic {
  if (identifiantDonne(options)) return new Anthropic(options);
  const plateforme = plateformeDemandee(env);
  if (plateforme === "aws" || plateforme === "google-cloud") return clientComplet(plateforme, options, env);
  if (plateforme !== "anthropic") {
    const { nom, classe } = PLATEFORMES[plateforme];
    throw new Error(`IRIS_PLATEFORME=${plateforme} : ${classe}, le client pour ${nom}, n’a pas toute la surface qu’attend le code d’Iris. npm run plateformes -- ${plateforme} dit ce qui y manque.`);
  }
  if (federationDemandee(env)) {
    const cle = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"].find((nom) => lire(env, nom));
    if (cle) {
      throw new Error(`${cle} et les variables de fédération sont définies ensemble : le SDK prendrait ${cle} sans rien dire. Retirez-la de cet environnement.`);
    }
    if (dansGitHubActions(env)) {
      return new Anthropic({
        ...options,
        credentials: oidcFederationProvider({
          identityTokenProvider: jetonGitHub(env, options.fetch ?? fetch),
          federationRuleId: lire(env, "ANTHROPIC_FEDERATION_RULE_ID") ?? "",
          organizationId: lire(env, "ANTHROPIC_ORGANIZATION_ID") ?? "",
          serviceAccountId: lire(env, "ANTHROPIC_SERVICE_ACCOUNT_ID"),
          workspaceId: lire(env, "ANTHROPIC_WORKSPACE_ID"),
          // L’échange part vers la même API que les requêtes
          baseURL: (options.baseURL ?? lire(env, "ANTHROPIC_BASE_URL") ?? "https://api.anthropic.com").replace(/\/$/, ""),
          fetch: options.fetch ?? fetch,
        }),
      });
    }
  }
  return new Anthropic(options);
}

// L’identité que creerClient prend dans cet environnement, en clair et sans
// secret : ni la clé, ni un jeton
export function decrireIdentite(env: Env = process.env): string[] {
  const federation = [
    `règle ${lire(env, "ANTHROPIC_FEDERATION_RULE_ID")}`,
    `compte de service ${lire(env, "ANTHROPIC_SERVICE_ACCOUNT_ID") ?? "celui de la règle"}`,
    `espace ${lire(env, "ANTHROPIC_WORKSPACE_ID") ?? "celui de la règle"}`,
    `organisation ${lire(env, "ANTHROPIC_ORGANIZATION_ID")}`,
  ];
  if (federationDemandee(env) && dansGitHubActions(env)) return ["Identité fédérée, par GitHub Actions (un jeton GitHub neuf à chaque échange)", ...federation];
  if (federationDemandee(env) && (lire(env, "ANTHROPIC_IDENTITY_TOKEN_FILE") || lire(env, "ANTHROPIC_IDENTITY_TOKEN"))) {
    return ["Identité fédérée, par le jeton d’identité de cet hôte", ...federation];
  }
  if (lire(env, "ANTHROPIC_API_KEY")) return ["Clé d’API (ANTHROPIC_API_KEY) : son type et son propriétaire se lisent dans la Console, ou dans npm run audit-organisation"];
  if (lire(env, "ANTHROPIC_AUTH_TOKEN")) return ["Jeton d’accès (ANTHROPIC_AUTH_TOKEN)"];
  return ["Aucun identifiant dans l’environnement : le SDK prend le profil de ant auth login, s’il y en a un"];
}
