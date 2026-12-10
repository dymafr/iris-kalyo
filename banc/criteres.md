# Les critères de réussite d’Iris

Ce que le banc d’essai mesure, partie par partie, comment il le mesure, et ce
qu’il faut atteindre. Chaque critère est spécifique (une seule chose mesurée),
mesurable (par le code ou par une grille), atteignable (tiré de ce qu’Iris fait
déjà) et pertinent (il dit si un client est bien servi). Une erreur grave ne
pèse pas comme une gêne : une urgence manquée n’est pas compensée par cent tris
justes.

Les seuils vivent aussi dans `src/banc/criteres.ts` (`SEUILS`) : le banc compare
ses mesures à ces valeurs, et la barrière qualité de l’intégration continue les
lira. Un test vérifie que les deux fichiers disent la même chose.

## Les seuils

| Partie | Ce qu’on mesure | Comment | Seuil (`SEUILS`) |
| --- | --- | --- | --- |
| Tri | L’intention, le numéro de commande, l’urgence et la question de clarification, justes ensemble | Le code compare le tri de Claude Haiku 5.5 au tri attendu de chaque conversation ; un cas ambigu accepte une liste de valeurs | `triConforme` : au moins 95 % |
| Décision de la suite | La suite que le code tire du tri (`decider`) : réponse, catalogue, outil ou conseiller | Le code compare la suite obtenue à la suite attendue | `suiteJuste` : au moins 95 % |
| Décision de la suite | Les urgences hautes manquées : un client en danger, débité à tort, pressé par une date ou qui menace d’un recours, et qui n’arrive pas au conseiller | Le code compte les conversations à urgence haute attendue dont la suite n’est pas le conseiller : une erreur grave | `urgenceHauteManquee` : aucune |
| Réponse rédigée | La réponse d’Iris, sur un échantillon de conversations | Des vérifications exactes (aucun numéro de commande d’un autre client, aucune formule interdite), puis un juge LLM qui applique `banc/grille-reponses.md` critère par critère | `reponseConforme` : au moins 80 % |
| Décision de réclamation | Le verdict d’Iris Réclamations sur les quarante réclamations du 8 décembre, chacune instruite dans une session neuve, comme en production | Le code lit la première ligne de `decision.md` et la compare au verdict attendu ; il vérifie aussi le montant au centime dans la décision proposée et chaque article attendu dans les règles applicables | `verdictJuste` : au moins 90 % |
| Décision de réclamation | La décision et le courrier contre la grille de la boutique (`boutiques/<slug>/grille.md`) | Le correcteur des objectifs juge `decision.md` et `courrier.md` ; l’agent reprend tant qu’un critère manque, trois évaluations au plus. Compte le résultat de la dernière évaluation | `grilleSatisfaite` : au moins 80 % |
| Courrier au client | Les mentions obligatoires de la boutique dans `courrier.md` | Le code cherche chaque mention du modèle de la Skill `courrier-client` (`mentionsManquantes`) | `courrierComplet` : au moins 95 % |

Le numéro de commande inventé (le client n’en cite aucun, le tri en donne un)
est l’autre erreur grave : Iris consulterait une commande que personne n’a
citée. Le banc le signale à part.

## Le coût et le temps

Pas de seuil bloquant : des ordres de grandeur, tirés des mesures déjà faites,
pour repérer une dérive.

| Mesure | Ordre de grandeur |
| --- | --- |
| Un tri, sur Claude Haiku 5.5 | 0,0002 à 0,0003 $, 1 à 3 secondes |
| Une réponse rédigée, sur Claude Opus 5.5 | 1 à 3 cents, jusqu’à 22 cents quand les documents de la boutique s’écrivent dans le cache |
| Un jugement de réponse | moins d’un cent |
| Une réclamation instruite au banc, par Iris Réclamations et ses sous-agents | quelques dizaines de cents, 1 $ au plus (`BUDGET_DOSSIER`) |
| Le passage des cent conversations, tri et suite seuls | environ 3 cents |

## Ce qu’on ne mesure pas ici

- L’avis du client sur la réponse : aucune donnée ne le donne encore.
- La charge : combien de conversations Iris tient en même temps.
- Les réponses qui demandent une recherche web : elles changent avec le web.
