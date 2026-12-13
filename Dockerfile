# syntax=docker/dockerfile:1
# 3rike Pay API only. The marketing site and customer payment pages are deployed
# separately from this repository to Vercel.
FROM node:24-alpine AS base
WORKDIR /app
# Prisma needs OpenSSL on Alpine
RUN apk add --no-cache openssl libc6-compat

# ---- API: install, generate the Prisma client, compile, then drop dev dependencies ----
FROM base AS build
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --include=dev --no-audit --no-fund
COPY prisma ./prisma
RUN npx prisma generate
COPY tsconfig.json ./
COPY src ./src
RUN npm run build
# The build fails if config.yaml has a typo, a wrong type, or a secret in it.
COPY config.yaml ./config.yaml
RUN node dist/config/checkConfig.js
# Keep the runtime image production-only without downloading the dependency tree a second time.
RUN npm prune --omit=dev --no-audit --no-fund

# ---- runtime ----
FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN apk add --no-cache openssl libc6-compat

COPY package.json package-lock.json ./
COPY --from=build /app/node_modules ./node_modules

COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY docker-start.sh ./docker-start.sh
COPY config.yaml ./config.yaml
# The gift card's artwork and fonts
COPY assets ./assets
# Prisma client generated files
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma

EXPOSE 3000

# docker-start.sh updates the schema (direct connection, 60s limit, never blocks startup), then starts the app.
CMD ["sh", "docker-start.sh"]
