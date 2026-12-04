import type Anthropic from "@anthropic-ai/sdk";

// Un passage cité par Iris : le document, la fiche produit ou la page web, la
// page pour un PDF, l’adresse pour une page web, et le texte exact
export interface Source {
  numero: number;
  document: string;
  page: number | null;
  adresse: string | null;
  extrait: string;
}

// Numérote les sources d’une réponse, dans l’ordre de leur première citation :
// un passage cité deux fois garde son numéro. Les citations viennent de l’API
// Messages ou de sa version bêta (le Tool Runner) : les mêmes champs.
type Citation = Anthropic.TextCitation | Anthropic.Beta.BetaTextCitation;
export function numeroterSources(): (citations: Citation[]) => Source[] {
  const sources: Source[] = [];
  return (citations) =>
    citations.map((citation) => {
      // Une fiche du catalogue porte son titre, et son adresse en source. Un
      // résultat de recherche web, son titre et son URL.
      const document =
        citation.type === "search_result_location"
          ? (citation.title ?? citation.source)
          : citation.type === "web_search_result_location"
            ? (citation.title ?? citation.url)
            : ("document_title" in citation && citation.document_title) || "Document";
      const page = citation.type === "page_location" ? citation.start_page_number : null;
      const adresse = citation.type === "web_search_result_location" ? citation.url : null;
      const extrait = extraitLisible(citation.cited_text.trim());
      const connue = sources.find((source) => source.document === document && source.extrait === extrait);
      if (connue) return connue;
      const source = { numero: sources.length + 1, document, page, adresse, extrait };
      sources.push(source);
      return source;
    });
}

// Le texte d’une page lue par web_fetch commence par son en-tête : ses
// métadonnées, entre deux lignes ---, puis ses liens de navigation. Sans fin
// de phrase avant le premier paragraphe, le premier passage cité de la page
// part de là : seule sa dernière ligne, la phrase citée, s’affiche.
function extraitLisible(texte: string): string {
  if (!texte.startsWith("---")) return texte;
  return texte.split("\n").filter((ligne) => ligne.trim()).at(-1) ?? texte;
}
