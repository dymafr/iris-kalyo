#!/usr/bin/env bash
# La requête de src/iris.ts, envoyée en HTTP avec curl.
# Usage, depuis la racine du projet : bash requetes/premiere-requete.sh
set -euo pipefail

# Charge ANTHROPIC_API_KEY depuis .env
set -a
source .env
set +a

curl -sS https://api.anthropic.com/v1/messages \
  -H "Content-Type: application/json" \
  -H "x-api-key: $ANTHROPIC_API_KEY" \
  -H "anthropic-version: 2026-10-21" \
  -d '{
    "model": "claude-opus-5-5",
    "max_tokens": 16000,
    "system": "Tu es Iris, l’assistante du service client d’Atelier Lumen, une boutique en ligne de luminaires. Réponds en français, en vouvoyant le client, en trois phrases au plus. Tu aides sur les commandes, les livraisons, les retours et les remboursements. Tu n’as pas accès aux commandes : si le client parle d’une commande précise, demande-lui son numéro et précise qu’un conseiller va vérifier. Ne promets jamais de remboursement.",
    "messages": [
      {"role": "user", "content": "Bonjour, j’ai reçu ma lampe hier mais l’abat-jour est fendu. Est-ce que je peux la renvoyer ?"}
    ]
  }'
echo
