---
name: courrier-client
description: Rédige et met en page le courrier qu’une boutique Kalyo Shop envoie à un client au sujet de sa réclamation, au format de cette boutique (ton, en-tête, formule de fin, mentions obligatoires), en Markdown ou en PDF. À utiliser pour tout courrier, toute réponse écrite ou tout avoir adressé au client d’une boutique Kalyo Shop.
---

# Courrier client d’une boutique Kalyo Shop

Chaque boutique a son modèle : `modeles/<boutique>.md`, où `<boutique>` est
l’identifiant de la boutique (`atelier-lumen`, par exemple ; le dossier
`modeles/` les donne toutes). Lisez seulement celui de la boutique du courrier.

## Étapes

1. Lisez le modèle de la boutique.
2. Rédigez le courrier en Markdown, dans cet ordre : l’objet, l’appel, le
   corps, la formule de fin, la signature, puis les mentions obligatoires,
   chacune sur sa ligne, recopiée mot pour mot.
3. Vérifiez le courrier avec le script de cette Skill :
   `python scripts/verifier_courrier.py <boutique> <fichier>`.
   Tant qu’il signale une mention manquante, corrigez et relancez-le.
4. Si on vous demande un PDF : une page A4, l’en-tête du modèle en haut, dans
   sa couleur d’accent, les mentions en pied de page, en petit. Passez le PDF
   au même script avant de le rendre.

## Règles

- Le corps reprend la décision qu’on vous donne, et elle seule : aucun montant,
  délai ni engagement qu’elle ne contient pas.
- Le ton, le vouvoiement ou le tutoiement, l’appel et la formule de fin sont
  ceux du modèle, jamais ceux d’une autre boutique.
- N’écrivez pas d’adresse, de téléphone ni de nom de médiateur absents du
  modèle.
- Le courrier est celui de la boutique : il ne nomme ni Kalyo ni Kalyo Shop.
