import type Anthropic from "@anthropic-ai/sdk";
import type { BetaManagedAgentsSession } from "@anthropic-ai/sdk/resources/beta/sessions/sessions";
import { mediane } from "./couts.ts";

// Le coût des réclamations, par boutique. Chaque réclamation est instruite dans
// une session de l’agent géré, qui porte la boutique, le client et la commande
// dans ses métadonnées (src/agent-gere.ts), et son coût dans son usage :
// usage.list_cost, au prix public, en cents (une chaîne : « 57 » vaut 0,57 $),
// temps d’exécution de la session compris. Pas besoin de journal : la session
// le tient, on la relit.

export interface CoutReclamations {
  boutique: string;
  sessions: number;
  cout: number; // en dollars
  moyenne: number;
  mediane: number;
  plusChere: { session: string; commande: string; cout: number };
}

// Le coût d’une session en dollars, ou null si l’API ne le donne pas encore
export function coutSession(session: BetaManagedAgentsSession): number | null {
  const cout = session.usage.list_cost;
  return cout ? Number(cout.amount) / 100 : null;
}

// Les sessions créées depuis une date, celles qu’on a archivées comprises :
// une réclamation close a coûté quand même. Seules celles qui portent une
// boutique dans leurs métadonnées sont des réclamations d’Iris. Les passages
// du banc d’essai (metadata.banc) en portent une aussi : ils se paient, mais
// pas par une boutique, et sont écartés.
export async function sessionsDeReclamation(anthropic: Anthropic, depuis?: string) {
  const sessions: BetaManagedAgentsSession[] = [];
  for await (const session of anthropic.beta.sessions.list({
    include_archived: true,
    ...(depuis && { "created_at[gte]": `${depuis}T00:00:00Z` }),
  })) {
    if (session.metadata?.boutique && !session.metadata.banc) sessions.push(session);
  }
  return sessions;
}

export function coutReclamationsParBoutique(sessions: BetaManagedAgentsSession[]): CoutReclamations[] {
  const boutiques = new Map<string, { session: string; commande: string; cout: number }[]>();
  for (const session of sessions) {
    const cout = coutSession(session);
    if (cout === null) continue; // une session sans coût connu ne fausse pas la moyenne
    const boutique = session.metadata.boutique ?? "?";
    const ligne = { session: session.id, commande: session.metadata.commande ?? "?", cout };
    boutiques.set(boutique, [...(boutiques.get(boutique) ?? []), ligne]);
  }
  return [...boutiques.entries()]
    .map(([boutique, lignes]) => {
      const cout = lignes.reduce((total, ligne) => total + ligne.cout, 0);
      return {
        boutique,
        sessions: lignes.length,
        cout,
        moyenne: cout / lignes.length,
        mediane: mediane(lignes.map((ligne) => ligne.cout)),
        plusChere: lignes.reduce((plus, ligne) => (ligne.cout > plus.cout ? ligne : plus)),
      };
    })
    .sort((a, b) => b.cout - a.cout);
}
