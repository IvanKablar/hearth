# Hearth in one container: the server and the built web app, without the tools for development.
#   docker build -t hearth .
# The database runs on its own (docker-compose.yml); point HEARTH_DATABASE_URL at it.

FROM node:24.24.0-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build:web

FROM node:24.24.0-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# Only what the server runs: React is bundled into web/dist; TypeScript is a dev tool and only an optional peer of viem.
RUN npm ci --omit=dev --omit=optional --ignore-scripts && npm cache clean --force
COPY src ./src
COPY --from=build /app/web/dist ./web/dist
USER node
EXPOSE 7777
CMD ["node", "src/server/main.ts"]
