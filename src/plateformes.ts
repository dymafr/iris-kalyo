import type Anthropic from "@anthropic-ai/sdk";
import type { ClientOptions } from "@anthropic-ai/sdk";
import { AnthropicAws } from "@anthropic-ai/aws-sdk";
import { AnthropicGoogleCloud } from "@anthropic-ai/google-cloud-sdk";
import type { ClientOptions as VertexOptions } from "@anthropic-ai/vertex-sdk";

// Iris chez le cloud d’un client : ce que chaque plateforme offre de ce
// qu’Iris utilise, qui l’exploite, qui la facture, qui traite les données, et
// le client du SDK qui y mène. Sources : les pages de platform.claude.com du
// 10/12/2026, citées au-dessus de chaque valeur. Chaque page de fonction porte
// la liste des plateformes où elle existe (« supportedPlatforms »).

export const PLATEFORMES_CONNUES = ["anthropic", "aws", "bedrock", "bedrock-runtime", "google-cloud", "vertex", "foundry"] as const;
export type Plateforme = (typeof PLATEFORMES_CONNUES)[number];

// Ce qu’Iris utilise, et où dans le code
export const USAGES_D_IRIS = {
  messages: { nom: "API Messages", ou: ["src/repondre.ts"] },
  sorties: { nom: "Sorties structurées", ou: ["src/tri.ts", "src/recapitulatif-du-matin.ts"] },
  outils: { nom: "Outils définis", ou: ["src/outils-iris.ts"] },
  cache: { nom: "Cache automatique", ou: ["src/repondre.ts"] },
  comptage: { nom: "Comptage de jetons", ou: ["src/historique.ts", "src/identite.ts"] },
  recherche: { nom: "Recherche web (web_search_20260318)", ou: ["src/outils-anthropic.ts"] },
  lecture: { nom: "Lecture web (web_fetch_20260318)", ou: ["src/outils-anthropic.ts"] },
  code: { nom: "Exécution de code", ou: ["src/outils-anthropic.ts", "src/skills.ts"] },
  files: { nom: "API Files", ou: ["src/fichiers.ts", "src/agent-gere.ts"] },
  mcp: { nom: "Connecteur MCP (mcp-client-2026-09-15)", ou: ["src/outils-mcp.ts", "src/connecteur-docs.ts"] },
  skills: { nom: "Agent Skills", ou: ["src/skills.ts"] },
  agents: { nom: "Agents gérés : agents et sessions", ou: ["src/agent-gere.ts"] },
  environnements: { nom: "Agents gérés : environnements cloud", ou: ["src/agent-gere.ts"] },
  memoire: { nom: "Agents gérés : stores de mémoire", ou: ["src/memoire.ts", "src/file-de-nuit.ts"] },
  coffres: { nom: "Agents gérés : coffres", ou: ["src/coffre.ts"] },
  deploiements: { nom: "Agents gérés : déploiements planifiés", ou: ["src/deploiement.ts", "src/nuit.ts"] },
  webhooks: { nom: "Agents gérés : webhooks", ou: ["conseiller/recepteur.ts"] },
  workflows: { nom: "Agents gérés : runs de workflow", ou: ["src/suivi-executions.ts"] },
  multiagent: { nom: "Agents gérés : multiagent (multiagent_20261001)", ou: ["src/agent-gere.ts"] },
  traces: { nom: "Traces OpenTelemetry du SDK", ou: ["src/traces.ts"] },
} as const;
export type Usage = keyof typeof USAGES_D_IRIS;

export type Statut = "oui" | "en partie" | "non" | "non documenté";
export interface Disponibilite {
  statut: Statut;
  note?: string;
}
const oui: Disponibilite = { statut: "oui" };
const non = (note?: string): Disponibilite => ({ statut: "non", ...(note && { note }) });
const enPartie = (note: string): Disponibilite => ({ statut: "en partie", note });
const nonDocumente = (note: string): Disponibilite => ({ statut: "non documenté", note });

export interface FichePlateforme {
  nom: string;
  court: string;
  exploitant: string;
  facturation: string;
  sousTraitant: string;
  paquet: string;
  classe: string;
  // Le client a-t-il toute la surface du client d’Anthropic (fichiers, agents
  // gérés…) ? Sinon le code d’Iris, qui l’attend, ne tourne pas tel quel
  clientComplet: boolean;
  // Les variables d’environnement qui donnent l’accès, chacune une liste de
  // possibilités : il en faut une de chaque groupe
  identifiants: string[][];
  usages: Record<Usage, Disponibilite>;
}

// Ce qui existe partout : l’API Messages, les sorties structurées, les outils
// définis (pages structured-outputs et define-tools : les sept plateformes,
// « stable »), le comptage de jetons (token-counting) et les traces du SDK
// (opentelemetry, sauf Google Cloud géré par Anthropic, non listé)
const PARTOUT = { messages: oui, sorties: oui, outils: oui, cache: oui, comptage: oui, traces: oui };

// L’API d’Anthropic et ses deux jumelles exploitées par Anthropic (Claude
// Platform on AWS, Google Cloud géré par Anthropic) : tout ce qu’Iris utilise
const TOUT: Record<Usage, Disponibilite> = {
  ...PARTOUT,
  recherche: oui,
  lecture: oui,
  code: oui,
  files: oui,
  mcp: oui,
  skills: oui,
  agents: oui,
  environnements: oui,
  memoire: oui,
  coffres: oui,
  deploiements: oui,
  webhooks: oui,
  workflows: oui,
  multiagent: oui,
};

// Les plateformes qui n’ont aucun outil serveur ni agent géré
const SANS_AGENTS = {
  environnements: non(),
  coffres: non(),
  deploiements: non(),
  webhooks: non(),
  workflows: non(),
  multiagent: non(),
};

export const PLATEFORMES: Record<Plateforme, FichePlateforme> = {
  anthropic: {
    nom: "API d’Anthropic",
    court: "API",
    exploitant: "Anthropic",
    facturation: "Anthropic",
    // manage-claude/api-and-data-retention
    sousTraitant: "Anthropic",
    paquet: "@anthropic-ai/sdk",
    classe: "Anthropic",
    clientComplet: true,
    identifiants: [["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_FEDERATION_RULE_ID"]],
    usages: TOUT,
  },
  aws: {
    // build-with-claude/claude-platform-on-aws : « Anthropic operates Claude
    // Platform on AWS », « bills through AWS Marketplace », « Anthropic is the
    // data processor for inference inputs and outputs »
    nom: "Claude Platform on AWS",
    court: "AWS",
    exploitant: "Anthropic",
    facturation: "AWS Marketplace, en Claude Consumption Units (0,01 $ l’unité)",
    sousTraitant: "Anthropic",
    paquet: "@anthropic-ai/aws-sdk",
    // « The SDK client for Claude Platform on AWS is in beta. »
    classe: "AnthropicAws (bêta)",
    clientComplet: true,
    identifiants: [["AWS_REGION", "AWS_DEFAULT_REGION", "ANTHROPIC_AWS_BASE_URL"], ["ANTHROPIC_AWS_WORKSPACE_ID"], ["ANTHROPIC_AWS_API_KEY", "AWS_ACCESS_KEY_ID", "AWS_PROFILE"]],
    usages: {
      ...TOUT,
      // agents-and-tools/mcp-connector : « `mcp-client-2025-11-20` | Messages
      // API | Claude Platform on AWS, Microsoft Foundry »
      mcp: enPartie("en-tête mcp-client-2025-11-20 seulement, serveurs MCP publics seulement"),
      // « After 6 hours, the session requires reauthentication »
      agents: enPartie("une session autonome se réauthentifie après 6 h"),
    },
  },
  bedrock: {
    // build-with-claude/claude-in-amazon-bedrock et claude-platform-on-aws
    // (tableau « Who operates the stack », « Billing », « Inference data processor »)
    nom: "Amazon Bedrock (bedrock-mantle)",
    court: "Bedrock",
    exploitant: "AWS",
    facturation: "AWS, service natif",
    sousTraitant: "AWS",
    paquet: "@anthropic-ai/bedrock-sdk",
    // « Only the `messages` and `beta.messages` resources are supported. »
    // (types du paquet) ; les agents gérés passent par AnthropicBedrock
    classe: "AnthropicBedrockMantle (messages seulement)",
    clientComplet: false,
    identifiants: [["AWS_REGION", "AWS_DEFAULT_REGION", "ANTHROPIC_BEDROCK_MANTLE_BASE_URL"], ["AWS_BEARER_TOKEN_BEDROCK", "AWS_ACCESS_KEY_ID", "AWS_PROFILE"]],
    usages: {
      ...PARTOUT,
      // « Server-side tools (code execution, web search, web fetch, advisor) »,
      // « Input sources (URL sources for images and documents, Files API) »,
      // « Agent infrastructure (Agent Skills, MCP connector, programmatic tool
      // calling) » : non pris en charge
      recherche: non(),
      lecture: non(),
      code: non(),
      files: non(),
      mcp: non(),
      skills: non(),
      // managed-agents/amazon-bedrock : bêta, exploités et facturés par AWS,
      // par un autre client (AnthropicBedrock), avec d’autres champs
      agents: enPartie("bêta, par le client AnthropicBedrock, champs propres à Bedrock (execution_identity, profils d’inférence)"),
      memoire: enPartie("par des outils de mémoire, en-tête managed-agents-2026-04-01"),
      ...SANS_AGENTS,
      // « The agent’s built-in tools run in your own AWS account or on your own machine. »
      environnements: non("les outils tournent dans AgentCore Runtime ou sur votre machine"),
      // « Agents reach MCP tools through Amazon Bedrock AgentCore Gateway »
      coffres: non("accès MCP par AgentCore Gateway et des rôles IAM"),
      // « You can use Amazon EventBridge to run agents on a schedule. »
      deploiements: non("Amazon EventBridge à la place"),
      // « The `multiagent_20261001` type and advisor models are not available. »
      multiagent: non("type coordinator seulement"),
    },
  },
  "bedrock-runtime": {
    // build-with-claude/claude-on-amazon-bedrock-legacy
    nom: "Amazon Bedrock (bedrock-runtime)",
    court: "Bedrock rt",
    exploitant: "AWS",
    facturation: "AWS, service natif",
    sousTraitant: "AWS",
    paquet: "@anthropic-ai/bedrock-sdk",
    // Types du paquet : messages sans countTokens ni batches
    classe: "AnthropicBedrock (messages sans comptage)",
    clientComplet: false,
    identifiants: [["AWS_REGION", "ANTHROPIC_BEDROCK_BASE_URL"], ["AWS_BEARER_TOKEN_BEDROCK", "AWS_ACCESS_KEY_ID", "AWS_PROFILE"]],
    usages: {
      ...PARTOUT,
      // build-with-claude/prompt-caching : « Automatic caching is available on
      // every platform except Amazon Bedrock (`bedrock-runtime`). There, the API
      // returns a 400 error for a top-level `cache_control` field »
      cache: enPartie("pas de cache automatique : points de cache explicites"),
      // token-counting : « Through Amazon Bedrock's `CountTokens` API »
      comptage: enPartie("par l’API CountTokens d’AWS, pas par le client du SDK"),
      recherche: non(),
      lecture: non(),
      code: non(),
      files: non(),
      mcp: non(),
      skills: non(),
      // « Claude Managed Agents » dans « Features not supported »
      agents: non(),
      memoire: non(),
      ...SANS_AGENTS,
    },
  },
  "google-cloud": {
    // build-with-claude/claude-models-on-google-cloud/anthropic-managed : « the
    // Claude API, run by Anthropic and reached through your Google Cloud
    // project », « bills through Google Cloud Marketplace », « Anthropic is the
    // data processor »
    nom: "Google Cloud, géré par Anthropic",
    court: "GC Anthropic",
    exploitant: "Anthropic",
    facturation: "Google Cloud Marketplace, en Claude Consumption Units (0,01 $ l’unité)",
    sousTraitant: "Anthropic",
    paquet: "@anthropic-ai/google-cloud-sdk",
    // « The SDK client for Claude Models on Google Cloud (Anthropic managed) is in beta. »
    classe: "AnthropicGoogleCloud (bêta)",
    clientComplet: true,
    identifiants: [["ANTHROPIC_GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_PROJECT", "ANTHROPIC_GOOGLE_CLOUD_BASE_URL"], ["ANTHROPIC_GOOGLE_CLOUD_WORKSPACE_ID"], ["GOOGLE_APPLICATION_CREDENTIALS"]],
    usages: {
      ...TOUT,
      // managed-agents/webhooks : « Beta | Claude API, Claude Platform on AWS »
      webhooks: non("non listés dans la documentation"),
      // Absente des trois pages OpenTelemetry
      traces: nonDocumente("non listées dans la documentation"),
    },
  },
  vertex: {
    // build-with-claude/claude-models-on-google-cloud/google-managed : « Google
    // operates Claude models as part of Google Cloud’s Agent Platform »,
    // « Google Cloud invoices you », « Google Cloud governs data handling »
    nom: "Google Cloud, géré par Google (ex-Vertex AI)",
    court: "GC Google",
    exploitant: "Google",
    facturation: "Google Cloud, comme usage d’Agent Platform",
    sousTraitant: "Google",
    paquet: "@anthropic-ai/vertex-sdk",
    classe: "AnthropicVertex (messages seulement)",
    clientComplet: false,
    identifiants: [["ANTHROPIC_VERTEX_PROJECT_ID"], ["CLOUD_ML_REGION"], ["GOOGLE_APPLICATION_CREDENTIALS"]],
    usages: {
      ...PARTOUT,
      // web-search-tool : « Only the basic web search tool (`web_search_20250305`), without dynamic filtering. »
      recherche: enPartie("web_search_20250305 seulement, sans filtrage dynamique"),
      // « Server-side tools: Code execution, web fetch, and advisor »,
      // « Input sources: The Files API », « Agent infrastructure: Agent
      // Skills, MCP connector » : non pris en charge
      lecture: non(),
      code: non(),
      files: non(),
      mcp: non(),
      skills: non(),
      agents: non(),
      memoire: non(),
      ...SANS_AGENTS,
    },
  },
  foundry: {
    // build-with-claude/claude-in-microsoft-foundry : « Anthropic-operated
    // service », « bills through the Azure Marketplace », « Anthropic acts as
    // an independent processor for Microsoft »
    nom: "Microsoft Foundry",
    court: "Foundry",
    exploitant: "Anthropic, sur Azure ou chez Anthropic",
    facturation: "Azure Marketplace, en Claude Consumption Units",
    sousTraitant: "Anthropic, sous-traitant indépendant de Microsoft",
    paquet: "@anthropic-ai/foundry-sdk",
    // Types du paquet : ni lots (« does not currently support the Batch
    // API »), ni models
    classe: "AnthropicFoundry (sans lots)",
    clientComplet: false,
    identifiants: [["ANTHROPIC_FOUNDRY_RESOURCE", "ANTHROPIC_FOUNDRY_BASE_URL"], ["ANTHROPIC_FOUNDRY_API_KEY"]],
    usages: {
      ...PARTOUT,
      recherche: enPartie("web_search_20250305 seulement, sans filtrage dynamique"),
      // « Deployments hosted on Azure support only `web_fetch_20250910` »
      lecture: enPartie("hébergé sur Azure : web_fetch_20250910 seulement"),
      // « Microsoft Foundry (hosted on Anthropic): stable » ; sur Azure : non
      code: enPartie("hébergé chez Anthropic seulement"),
      files: enPartie("hébergé chez Anthropic seulement"),
      skills: enPartie("hébergé chez Anthropic seulement"),
      mcp: enPartie("en-tête mcp-client-2025-11-20 seulement"),
      // « Claude features not supported for Claude in Microsoft Foundry » : « Claude Managed Agents »
      agents: non(),
      memoire: non(),
      ...SANS_AGENTS,
    },
  },
};

// L’ID d’un modèle d’Iris sur une plateforme (formats des pages du 10/12/2026)
export function modeleSur(plateforme: Plateforme, modele: string): string {
  // « Model IDs in Claude in Amazon Bedrock carry an `anthropic.` provider prefix. »
  if (plateforme === "bedrock") return `anthropic.${modele}`;
  // « pass its inference profile ID: a prefix, a period, and the base model
  // ID. For example, global.anthropic.claude-opus-5-5 »
  if (plateforme === "bedrock-runtime") return `global.anthropic.${modele}`;
  // Avant Claude 4.6 : « The Claude API ID, with `@` in place of the hyphen
  // before the snapshot date »
  if (plateforme === "vertex") return modele.replace(/-(\d{8})$/, "@$1");
  // Foundry : le nom du déploiement, par défaut l’ID du modèle. Les autres :
  // les mêmes ID que l’API d’Anthropic
  return modele;
}

export type Env = Record<string, string | undefined>;
export const lire = (env: Env, nom: string) => env[nom]?.trim() || undefined;

export function plateformeDemandee(env: Env = process.env): Plateforme {
  const valeur = lire(env, "IRIS_PLATEFORME") ?? "anthropic";
  if (!(PLATEFORMES_CONNUES as readonly string[]).includes(valeur)) {
    throw new Error(`IRIS_PLATEFORME=${valeur} : plateforme inconnue (${PLATEFORMES_CONNUES.join(", ")})`);
  }
  return valeur as Plateforme;
}

// Ce qui manque dans l’environnement pour joindre la plateforme : une variable
// de chaque groupe. On ne regarde que les variables : ni profil sur le disque,
// ni identifiants de la machine
export function identifiantsManquants(plateforme: Plateforme, env: Env = process.env): string[] {
  return PLATEFORMES[plateforme].identifiants.filter((groupe) => !groupe.some((nom) => lire(env, nom))).map((groupe) => groupe.join(" ou "));
}

// Pour les tests : un client d’authentification Google (google-auth-library)
// qui a déjà son jeton, à la place des identifiants de la machine
// (Application Default Credentials)
export interface Essai {
  authGoogle?: NonNullable<VertexOptions["authClient"]>;
}

// Les options du SDK communes à tous les clients, sans identifiant : chaque
// plateforme a les siens
function sansIdentifiant({ apiKey, authToken, credentials, config, profile, baseURL, ...reste }: ClientOptions) {
  return reste;
}

// Le client complet d’une plateforme exploitée par Anthropic, pour
// creerClient : il a toute la surface du client d’Anthropic. Chaque option
// vient de l’environnement donné, sous le nom que lit le paquet
export function clientComplet(plateforme: "aws" | "google-cloud", options: ClientOptions = {}, env: Env = process.env, essai: Essai = {}): Anthropic {
  const communes = sansIdentifiant(options);
  if (plateforme === "aws") {
    return new AnthropicAws({
      ...communes,
      baseURL: lire(env, "ANTHROPIC_AWS_BASE_URL"),
      awsRegion: lire(env, "AWS_REGION") ?? lire(env, "AWS_DEFAULT_REGION"),
      // L’en-tête anthropic-workspace-id, « required on inference and resource requests »
      workspaceId: lire(env, "ANTHROPIC_AWS_WORKSPACE_ID"),
      apiKey: lire(env, "ANTHROPIC_AWS_API_KEY"),
      awsProfile: lire(env, "AWS_PROFILE"),
    });
  }
  return new AnthropicGoogleCloud({
    ...communes,
    baseURL: lire(env, "ANTHROPIC_GOOGLE_CLOUD_BASE_URL"),
    project: lire(env, "ANTHROPIC_GOOGLE_CLOUD_PROJECT") ?? lire(env, "GOOGLE_CLOUD_PROJECT"),
    workspaceId: lire(env, "ANTHROPIC_GOOGLE_CLOUD_WORKSPACE_ID"),
    // Sans client donné : les identifiants Google de la machine
    ...(essai.authGoogle && { authClient: essai.authGoogle }),
  });
}

const SIGNES: Record<Statut, string> = { oui: "oui", "en partie": "en partie", non: "non", "non documenté": "?" };

// Le tableau « ce qu’Iris garde, ce qu’elle perd » : une ligne par usage, une
// colonne par plateforme
export function tableauDesPertes(): { entetes: string[]; lignes: string[][] } {
  return {
    entetes: ["Iris utilise", ...PLATEFORMES_CONNUES.map((plateforme) => PLATEFORMES[plateforme].court)],
    lignes: (Object.keys(USAGES_D_IRIS) as Usage[]).map((usage) => [USAGES_D_IRIS[usage].nom, ...PLATEFORMES_CONNUES.map((plateforme) => SIGNES[PLATEFORMES[plateforme].usages[usage].statut])]),
  };
}

// Le bilan d’une plateforme : ce qu’Iris y garde, en partie, et ce qu’elle perd
export function bilan(plateforme: Plateforme): Record<Statut, Usage[]> {
  const parStatut: Record<Statut, Usage[]> = { oui: [], "en partie": [], non: [], "non documenté": [] };
  for (const usage of Object.keys(USAGES_D_IRIS) as Usage[]) parStatut[PLATEFORMES[plateforme].usages[usage].statut].push(usage);
  return parStatut;
}
