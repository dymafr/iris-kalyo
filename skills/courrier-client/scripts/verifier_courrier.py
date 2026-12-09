"""Vérifie qu’un courrier porte les mentions obligatoires de sa boutique.

    python scripts/verifier_courrier.py <boutique> <courrier.md ou courrier.pdf>

Les mentions viennent de la section « Mentions obligatoires » du modèle de la
boutique. Le script affiche OK et sort en 0 si toutes y sont ; sinon il liste
celles qui manquent et sort en 1.
"""

import re
import sys
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent


def mentions(boutique: str) -> list[str]:
    modele = SKILL / "modeles" / f"{boutique}.md"
    if not modele.exists():
        connues = ", ".join(sorted(p.stem for p in (SKILL / "modeles").glob("*.md")))
        sys.exit(f"Boutique inconnue : {boutique} (modèles : {connues})")
    section = modele.read_text(encoding="utf-8").split("## Mentions obligatoires", 1)[1]
    section = section.split("\n## ", 1)[0]
    return [ligne[2:].strip() for ligne in section.splitlines() if ligne.startswith("- ")]


def lire(chemin: Path) -> str:
    if chemin.suffix.lower() == ".pdf":
        from pypdf import PdfReader

        return "\n".join(page.extract_text() or "" for page in PdfReader(chemin).pages)
    return chemin.read_text(encoding="utf-8")


def normaliser(texte: str) -> str:
    # Une mention peut passer à la ligne dans un PDF, et l’apostrophe varier
    texte = texte.replace("'", "’").replace(" ", " ").replace(" ", " ")
    return re.sub(r"\s+", " ", texte)


def main() -> None:
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    boutique, chemin = sys.argv[1], Path(sys.argv[2])
    texte = normaliser(lire(chemin))
    manquantes = [m for m in mentions(boutique) if normaliser(m) not in texte]
    if manquantes:
        print(f"{chemin.name} : {len(manquantes)} mention(s) manquante(s) pour {boutique}")
        for mention in manquantes:
            print(f"- {mention}")
        sys.exit(1)
    print(f"{chemin.name} : OK, les mentions obligatoires de {boutique} y sont")


if __name__ == "__main__":
    main()
