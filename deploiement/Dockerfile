# L’image du serveur MCP du back-office, qui sert aussi au back-office de
# démonstration. Construite par compose.yaml, depuis la racine du projet.
FROM node:24-slim
WORKDIR /app

# Les dépendances, aux versions de package-lock.json : tsx compris, qui exécute
# le TypeScript comme les scripts npm (Node seul refuse les propriétés de
# paramètre de src/back-office.ts)
COPY package.json package-lock.json ./
RUN npm ci

COPY src ./src
COPY kalyo-shop ./kalyo-shop
COPY mcp-kalyo-shop ./mcp-kalyo-shop
# Le récepteur des webhooks, et le prompt du récapitulatif du matin
COPY conseiller ./conseiller
COPY prompts ./prompts
# Son registre SQLite s’écrit dans donnees/, monté en volume
RUN mkdir donnees && chown node:node donnees

# Le processus ne tourne pas en root
USER node
CMD ["./node_modules/.bin/tsx", "mcp-kalyo-shop/serveur.ts"]
