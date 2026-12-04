import type Anthropic from "@anthropic-ai/sdk";

// Un passage cité par Iris : le document ou la fiche produit, la page pour un
// PDF, et le texte exact
export interface Source {
  numero: number;
  document: string;
  page: number | null;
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
      // Une fiche du catalogue porte son titre, et son adresse en source
      const document =
        citation.type === "search_result_location"
          ? (citation.title ?? citation.source)
          : ("document_title" in citation && citation.document_title) || "Document";
      const page = citation.type === "page_location" ? citation.start_page_number : null;
      const extrait = citation.cited_text.trim();
      const connue = sources.find((source) => source.document === document && source.extrait === extrait);
      if (connue) return connue;
      const source = { numero: sources.length + 1, document, page, extrait };
      sources.push(source);
      return source;
    });
}
