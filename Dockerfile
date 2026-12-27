# The three services of the map, each its own image: docker build --target web|ingest|worker .
# Everything they keep is in /app/data. Minecraft's textures are not included; "setup" in compose.yaml downloads them.

FROM --platform=$BUILDPLATFORM node:22-slim AS web-build
WORKDIR /app
COPY api/package*.json api/
COPY web/package*.json web/
RUN npm ci --prefix api --no-audit --no-fund && npm ci --prefix web --no-audit --no-fund
COPY api api
COPY web web
RUN npm run build --prefix web && npm prune --prefix api --omit=dev && mkdir data

FROM --platform=$BUILDPLATFORM eclipse-temurin:25-jdk AS java-build
WORKDIR /app
COPY gradlew *.gradle.kts ./
COPY gradle gradle
COPY projection projection
COPY sync sync
COPY store store
COPY ingest ingest
COPY worker worker
COPY plugin plugin
COPY testworld testworld
RUN ./gradlew --no-daemon -q :ingest:installDist :worker:installDist && mkdir data

FROM node:22-slim AS web
WORKDIR /app
COPY --from=web-build /app/api/package.json api/
COPY --from=web-build /app/api/node_modules api/node_modules
COPY --from=web-build /app/web/dist web/dist
COPY api/src api/src
COPY tools tools
COPY --from=web-build --chown=1000:1000 /app/data data
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 WEB_DIR=/app/web/dist TILES_DIR=/app/data/tiles CACHE_DIR=/app/data/cache AREAS_FILE=/app/data/areas.geojson
USER 1000:1000
VOLUME /app/data
EXPOSE 8080
CMD ["node", "api/src/server.ts"]

FROM eclipse-temurin:25-jre AS ingest
WORKDIR /app
COPY --from=java-build /app/ingest/build/install/ingest ingest
COPY --from=java-build --chown=1000:1000 /app/data data
ENV HOST=0.0.0.0 ARCHIVE_DIR=/app/data/archive TILES_DIR=/app/data/tiles WORK_DIR=/app/data/work
USER 1000:1000
VOLUME /app/data
EXPOSE 8080
ENTRYPOINT ["ingest/bin/ingest"]

FROM eclipse-temurin:25-jre AS worker
WORKDIR /app
COPY --from=java-build /app/worker/build/install/worker worker
COPY --from=java-build --chown=1000:1000 /app/data data
ENV HOST=0.0.0.0 ARCHIVE_DIR=/app/data/archive TILES_DIR=/app/data/tiles WORK_DIR=/app/data/work
USER 1000:1000
VOLUME /app/data
ENTRYPOINT ["worker/bin/worker"]
CMD ["serve", "/app/data/minecraft/client-26.3.jar"]
