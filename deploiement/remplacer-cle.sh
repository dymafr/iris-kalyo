#!/bin/sh
# Remplace la clé d’API du récepteur, sur le VPS, sans coupure :
#   cd deploiement && ./remplacer-cle.sh          la clé se colle, sans écho
#   ./remplacer-cle.sh < fichier                   ou se lit dans un fichier
# La clé arrive par l’entrée standard, jamais en argument : un argument se lit
# dans la liste des processus et dans l’historique du shell.
#
# 1. la nouvelle clé remplace ANTHROPIC_API_KEY dans .env, gardé en 600 ;
# 2. le seul service recepteur redémarre (les autres ne bougent pas) ;
# 3. npm run identite, dans son conteneur, vérifie qu’Anthropic l’accepte.
# Si la vérification échoue, l’ancienne clé revient. Sinon, désactiver
# l’ancienne dans la Console, attendre, puis la supprimer.
set -eu
cd "$(dirname "$0")"
umask 077

if [ -t 0 ]; then
  printf 'Nouvelle clé du compte de service iris-recepteur : ' >&2
  stty -echo
  trap 'stty echo' EXIT INT TERM
  IFS= read -r cle || true
  stty echo
  printf '\n' >&2
else
  IFS= read -r cle || true
fi
case "$cle" in
  sk-ant-admin*) echo "C’est une clé Admin : le récepteur a besoin d’une clé d’API" >&2; exit 1 ;;
  sk-ant-*) ;;
  *) echo "Ce n’est pas une clé d’API Anthropic (sk-ant-…)" >&2; exit 1 ;;
esac
case "$cle" in
  *[[:space:]]*) echo "La clé contient un espace : recopiez-la" >&2; exit 1 ;;
esac
[ -f .env ] || { echo "Pas de .env dans $(pwd) : partez de .env.example" >&2; exit 1; }

# Le nouveau .env s’écrit à côté (umask 077 : lisible par vous seul), ligne à
# ligne avec les commandes du shell : la clé ne passe dans les arguments
# d’aucun programme
ancien=.env.precedent
cp -p .env "$ancien"
chmod 600 "$ancien"
remplacee=non
while IFS= read -r ligne || [ -n "$ligne" ]; do
  case "$ligne" in
    ANTHROPIC_API_KEY=*) printf 'ANTHROPIC_API_KEY=%s\n' "$cle"; remplacee=oui ;;
    *) printf '%s\n' "$ligne" ;;
  esac
done < "$ancien" > .env.nouveau
[ "$remplacee" = oui ] || printf 'ANTHROPIC_API_KEY=%s\n' "$cle" >> .env.nouveau
chmod 600 .env.nouveau
mv .env.nouveau .env

docker compose up -d --no-deps recepteur
if docker compose exec -T recepteur npm run identite; then
  rm -f "$ancien"
  echo "Nouvelle clé en place. Désactivez l’ancienne dans la Console, puis supprimez-la." >&2
else
  echo "La nouvelle clé est refusée : l’ancienne revient" >&2
  mv "$ancien" .env
  chmod 600 .env
  docker compose up -d --no-deps recepteur
  exit 1
fi
