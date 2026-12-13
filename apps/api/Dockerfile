# Metrivo API — production image (multi-stage)
# Build context: apps/api/

# ---- Stage 1: build ----
FROM node:22-alpine AS build
WORKDIR /app

# The lockfile is produced and verified with npm 11; Node 22 images may bundle
# npm 10, which interprets this lockfile differently.
RUN npm install --global --ignore-scripts npm@11.20.0 \
    && test "$(npm --version)" = "11.20.0"

# Install all dependencies (incl. dev) needed for prisma generate + nest build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts \
    && node node_modules/@prisma/engines/scripts/postinstall.js \
    && npm run install --prefix node_modules/argon2

COPY prisma ./prisma
RUN npm run prisma:generate

COPY tsconfig*.json nest-cli.json ./
COPY src ./src
COPY scripts ./scripts
RUN npx nest build

# ---- Stage 2: runtime ----
FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

# Run as a non-root user
RUN addgroup -S metrivo && adduser -S metrivo -G metrivo
RUN npm install --global --ignore-scripts npm@11.20.0 \
    && test "$(npm --version)" = "11.20.0"

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts \
    && npm run install --prefix node_modules/argon2 \
    && rm -rf node_modules/prisma node_modules/@prisma/config node_modules/deepmerge-ts node_modules/effect \
    && npm pkg delete devDependencies \
    && rm -f package-lock.json

# Copy the Prisma client generated in the build stage without its CLI toolchain.
COPY --from=build --chown=metrivo:metrivo /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build --chown=metrivo:metrivo /app/dist ./dist
COPY --from=build --chown=metrivo:metrivo /app/prisma ./prisma
COPY --from=build --chown=metrivo:metrivo /app/prisma/baseline ./prisma/baseline
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

USER metrivo
EXPOSE 3000

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
