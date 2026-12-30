# The three services of the map, each its own image: docker build --target web|ingest|worker .
# Everything they keep is in /app/data. Minecraft's textures are not included; "setup" in deploy/compose.yaml downloads them.

FROM --platform=$BUILDPLATFORM node:22-slim AS web-build
WORKDIR /app
COPY package*.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY tools/package.json tools/
RUN npm ci --workspace apps/api --workspace apps/web --no-audit --no-fund
COPY apps/api apps/api
COPY apps/web apps/web
RUN npm run build \
  && npm ci --workspace apps/api --omit=dev --no-audit --no-fund \
  && mkdir data

FROM --platform=$BUILDPLATFORM eclipse-temurin:25-jdk AS java-build
WORKDIR /app
COPY gradlew *.gradle.kts ./
COPY gradle gradle
COPY packages packages
COPY apps/ingest apps/ingest
COPY apps/plugin apps/plugin
COPY apps/worker apps/worker
COPY tools/testworld tools/testworld
RUN ./gradlew --no-daemon -q :ingest:installDist :worker:installDist && mkdir data

FROM node:22-slim AS web
WORKDIR /app
COPY package.json ./
COPY --from=web-build /app/node_modules node_modules
COPY --from=web-build /app/apps/web/dist apps/web/dist
COPY apps/api/package.json apps/api/
COPY apps/api/src apps/api/src
COPY tools/setup tools/setup
COPY --from=web-build --chown=1000:1000 /app/data data
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 \
  WEB_DIR=/app/apps/web/dist TILES_DIR=/app/data/tiles CACHE_DIR=/app/data/cache AREAS_FILE=/app/data/areas.geojson
USER 1000:1000
VOLUME /app/data
EXPOSE 8080
CMD ["node", "apps/api/src/server.ts"]

FROM eclipse-temurin:25-jre AS ingest
WORKDIR /app
COPY --from=java-build /app/apps/ingest/build/install/ingest ingest
COPY --from=java-build --chown=1000:1000 /app/data data
ENV HOST=0.0.0.0 ARCHIVE_DIR=/app/data/archive TILES_DIR=/app/data/tiles WORK_DIR=/app/data/work
USER 1000:1000
VOLUME /app/data
EXPOSE 8080
ENTRYPOINT ["ingest/bin/ingest"]

FROM eclipse-temurin:25-jre AS worker
WORKDIR /app
COPY --from=java-build /app/apps/worker/build/install/worker worker
COPY --from=java-build --chown=1000:1000 /app/data data
ENV HOST=0.0.0.0 ARCHIVE_DIR=/app/data/archive TILES_DIR=/app/data/tiles WORK_DIR=/app/data/work
USER 1000:1000
VOLUME /app/data
ENTRYPOINT ["worker/bin/worker"]
CMD ["serve", "/app/data/minecraft/client-26.3.jar"]
