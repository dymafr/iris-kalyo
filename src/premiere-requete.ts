import type { MessageCountTokensParams, MessageTokensCount } from "@anthropic-ai/sdk/resources/messages";
import { AnthropicBedrock, AnthropicBedrockMantle } from "@anthropic-ai/bedrock-sdk";
import { AnthropicFoundry } from "@anthropic-ai/foundry-sdk";
import { AnthropicVertex } from "@anthropic-ai/vertex-sdk";
import { clientComplet, type Env, type Essai, lire, modeleSur, type Plateforme } from "./plateformes.ts";

// La première requête d’Iris sur une autre plateforme, par le client du
// paquet de cette plateforme. Ces paquets ne se chargent qu’ici : creerClient
// (src/client.ts), que tout le code importe, ne charge que ceux des clients
// complets.

// Ce que la première requête attend d’un client : compter des jetons
interface Compteur {
  messages: { countTokens(requete: MessageCountTokensParams): PromiseLike<MessageTokensCount> };
}

// Le modèle du tri d’Iris, le plus petit : la première requête ne coûte rien
// (un comptage) ou presque (un jeton généré)
export const MODELE_ESSAI = "claude-haiku-5-5";

// La première requête sur une plateforme autre que l’API d’Anthropic : un
// comptage de jetons, ou, sur bedrock-runtime qui n’en a pas dans le SDK, une
// réponse d’un seul jeton. Ne l’appeler que si identifiantsManquants est vide
export async function premiereRequete(plateforme: Exclude<Plateforme, "anthropic">, env: Env = process.env, essai: Essai = {}): Promise<string> {
  const model = modeleSur(plateforme, MODELE_ESSAI);
  const messages: MessageCountTokensParams["messages"] = [{ role: "user", content: "Bonjour Iris" }];
  const compter = async (client: Compteur) => `${(await client.messages.countTokens({ model, messages })).input_tokens} jetons comptés par ${model}`;
  const region = lire(env, "AWS_REGION") ?? lire(env, "AWS_DEFAULT_REGION");
  switch (plateforme) {
    case "aws":
    case "google-cloud":
      return compter(clientComplet(plateforme, { maxRetries: 0 }, env, essai));
    case "bedrock":
      return compter(
        new AnthropicBedrockMantle({
          maxRetries: 0,
          baseURL: lire(env, "ANTHROPIC_BEDROCK_MANTLE_BASE_URL"),
          awsRegion: region,
          apiKey: lire(env, "AWS_BEARER_TOKEN_BEDROCK"),
          awsProfile: lire(env, "AWS_PROFILE"),
        }),
      );
    case "bedrock-runtime": {
      // Ni clé d’accès ni clé secrète : le client les prend dans
      // l’environnement, ou un jeton porteur (AWS_BEARER_TOKEN_BEDROCK)
      const client = new AnthropicBedrock({ maxRetries: 0, baseURL: lire(env, "ANTHROPIC_BEDROCK_BASE_URL"), awsRegion: region, apiKey: lire(env, "AWS_BEARER_TOKEN_BEDROCK") });
      const reponse = await client.messages.create({ model, max_tokens: 1, messages });
      return `${reponse.usage.input_tokens} jetons en entrée, ${reponse.usage.output_tokens} en sortie, par ${model}`;
    }
    case "vertex":
      return compter(
        new AnthropicVertex({
          maxRetries: 0,
          baseURL: lire(env, "ANTHROPIC_VERTEX_BASE_URL"),
          projectId: lire(env, "ANTHROPIC_VERTEX_PROJECT_ID"),
          region: lire(env, "CLOUD_ML_REGION"),
          ...(essai.authGoogle && { authClient: essai.authGoogle }),
        }),
      );
    case "foundry":
      return compter(
        new AnthropicFoundry({
          maxRetries: 0,
          baseURL: lire(env, "ANTHROPIC_FOUNDRY_BASE_URL"),
          resource: lire(env, "ANTHROPIC_FOUNDRY_RESOURCE"),
          apiKey: lire(env, "ANTHROPIC_FOUNDRY_API_KEY"),
        }),
      );
  }
}
