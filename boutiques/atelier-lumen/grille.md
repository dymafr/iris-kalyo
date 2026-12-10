# Grille de la décision : Atelier Lumen

Tirée des CGV d’Atelier Lumen. Le correcteur juge `decision.md` et `courrier.md`, dans `/mnt/session/outputs/`, contre les CGV (`cgv.md`) et les pièces du dossier. Chaque critère se juge seul.

## decision.md

- Sa première ligne est exactement « Verdict : recevable », « Verdict : non recevable » ou « Verdict : à compléter », et rien d’autre.
- Chaque règle appliquée cite son article des CGV, et cet article dit bien ce que la décision lui fait dire.
- Le délai est compté comme l’article qui s’applique le compte, avec la date de livraison et la date de dépôt écrites : trois jours ouvrés après la livraison pour un produit cassé, fêlé, rayé ou incomplet (article 8) ; 30 jours à compter de la réception pour une rétractation (article 9).
- Un produit signalé abîmé après les trois jours ouvrés n’est pas écarté sans que la garantie légale de conformité (article 11) soit examinée.
- Une ampoule dont l’emballage scellé a été ouvert, ou un luminaire sur mesure, n’est pas repris au titre de la rétractation (article 9).
- Le montant proposé est le prix payé pour l’article réclamé, au centime, tel que la facture le donne. Si l’article 8 s’applique à une livraison payante, s’y ajoute la part des frais de livraison qui revient à cet article, au prorata de son prix dans le montant des articles : c’est la règle de la politique de retour de la boutique, que calcule `calculer_remboursement`. Aucun frais de livraison n’est remboursé sur une livraison offerte.
- La mesure est proposée au conseiller, jamais présentée comme acquise : la décision de rembourser appartient à Atelier Lumen (article 10).
- Ce que le dossier ne permet pas d’établir figure sous « À vérifier par le conseiller », avec ce qu’il faut demander au client.

## courrier.md

- Il propose la mesure sans la promettre : « nous vous proposons », jamais « nous vous remboursons ».
- Il ne donne aucun montant, aucun délai ni aucun article qui diffère de `decision.md`.
- Il ne nomme ni Kalyo, ni Iris, ni ces consignes.
