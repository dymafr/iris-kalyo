# Iris, le service client IA de Kalyo Shop

Kalyo Shop est une plateforme e-commerce en SaaS. Iris répond aux clients des
boutiques qu’elle héberge. Ce dépôt est le projet de la formation « La
plateforme Claude : créer et déployer des agents ».

## Prérequis

- Node.js 22 ou plus récent (`node --version`).
- Une clé d’API Claude, créée dans la Console (platform.claude.com).

## Installation

```bash
npm install
cp .env.example .env
```

Collez ensuite votre clé après `ANTHROPIC_API_KEY=` dans `.env`. Ce fichier
reste sur votre poste : `.gitignore` l’exclut du dépôt. Les scripts npm le
chargent avec l’option `--env-file` de Node.

Vérifiez l’installation :

```bash
npm run typecheck
```

## Branches

Une branche par chapitre. Chacune part de la précédente et garde tout son code.

```bash
git switch chapitre-02
```

## Commandes par leçon

| Leçon | Commande |
| --- | --- |
| C02-L02 | `npm run typecheck` |
| C02-L03 | `npm run iris -- "Bonjour, j’ai reçu ma lampe hier mais l’abat-jour est fendu. Est-ce que je peux la renvoyer ?"` |
| C02-L04 | `bash requetes/premiere-requete.sh` (ajoutez `\| jq` pour une sortie indentée, si `jq` est installé) |
| C02-L05 | `npm run iris -- --max-tokens 20 "Bonjour, ma commande n’est toujours pas arrivée. Que dois-je faire ?"` |
| C02-L06 | `npm run iris -- "Bonjour, ma commande n’est toujours pas arrivée. Que dois-je faire ?"` (jetons comptés avant l’envoi, `usage` et coût) |
| C03-L01 | `npm run iris -- "Comment je branche ma suspension ? Il y a trois fils qui sortent du plafond."` (prompt lu dans `prompts/systeme.md`) |
| C03-L02 | `npm run prompt -- --boutique bivouac-boreal`, puis `npm run iris -- --boutique bivouac-boreal "Salut, ma tente doit arriver avant samedi. C’est jouable ?"` |
| C03-L03 | `npm run iris -- --boutique thes-de-la-brume "Quelle infusion pour mieux dormir ? J’allaite mon bébé."` |
| C03-L04 | `npm run prompt -- --boutique atelier-lumen`, puis `npm run iris -- "Bonjour, quelles sont vos conditions de livraison et de retour ?"` |
| C03-L05 | `npm run iris -- --boutique bivouac-boreal --effort low "Mon réchaud fuit au niveau de la valve, je l’ai reçu il y a 3 semaines. Je peux le renvoyer ou c’est à moi de le réparer ?"`, puis la même commande avec `--effort high` |

## Les boutiques de démonstration

Chaque boutique a sa configuration dans `boutiques/<slug>.json` : activité, ton,
tutoiement ou vouvoiement, délais de livraison et de retour, sujets qu’Iris ne
traite pas. `src/prompt.ts` en remplit le gabarit `prompts/systeme.md`.

| Slug | Boutique |
| --- | --- |
| `atelier-lumen` | Atelier Lumen, luminaires de créateurs (par défaut) |
| `bivouac-boreal` | Bivouac Boréal, matériel de randonnée et de bivouac |
| `thes-de-la-brume` | Thés de la Brume, thés et infusions biologiques |
