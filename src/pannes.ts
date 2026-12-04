import Anthropic from "@anthropic-ai/sdk";

// Quand l’API échoue, le SDK lève une erreur typée : sa classe dit ce qui s’est
// passé. Le client du chat n’en lit qu’une phrase ; le détail va au journal.

// Une panne passagère : surcharge (529), panne de l’API (500), limite de débit
// (429), réseau ou délai dépassé. Le SDK a déjà réessayé, sans succès. Une erreur
// arrivée en plein flux n’a pas de statut HTTP : seul son type la décrit.
export function estPassagere(erreur: unknown): boolean {
  return (
    erreur instanceof Anthropic.InternalServerError ||
    erreur instanceof Anthropic.RateLimitError ||
    erreur instanceof Anthropic.APIConnectionError ||
    (erreur instanceof Anthropic.APIError && (erreur.type === "overloaded_error" || erreur.type === "api_error"))
  );
}

// Ce que le widget affiche. Une panne passagère : réessayer suffira. Le reste
// (requête invalide, clé refusée…) vient de notre code ou de notre compte : le
// client n’y peut rien.
export function messageDePanne(erreur: unknown): string {
  return estPassagere(erreur)
    ? "Iris est très sollicitée en ce moment. Réessayez dans un instant."
    : "Iris est indisponible pour le moment. Réessayez plus tard.";
}

// Ce que le journal du serveur garde de l’erreur
export function detailDePanne(erreur: InstanceType<typeof Anthropic.APIError>): object {
  return {
    classe: erreur.constructor.name,
    statut: erreur.status,
    type: erreur.type,
    requestId: erreur.requestID,
    message: erreur.apiMessage ?? erreur.message,
    // Une limite de débit dit combien de secondes attendre
    retryAfter: erreur.headers?.get("retry-after") ?? undefined,
  };
}
