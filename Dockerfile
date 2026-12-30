# The three services of the map, each its own image: docker build --target frontend|receiver|converter .
# Everything they keep is in /app/data. Minecraft's textures are not included; "setup" in deploy/compose.yaml downloads them.

FROM --platform=$BUILDPLATFORM node:22-slim AS frontend-build
WORKDIR /app
COPY package*.json ./
COPY apps/api/package.json apps/api/
COPY apps/frontend/package.json apps/frontend/
COPY tools/package.json tools/
RUN npm ci --workspace apps/api --workspace apps/frontend --no-audit --no-fund
COPY apps/api apps/api
COPY apps/frontend apps/frontend
RUN npm run build \
  && npm ci --workspace apps/api --omit=dev --no-audit --no-fund \
  && mkdir data

FROM --platform=$BUILDPLATFORM eclipse-temurin:25-jdk AS java-build
WORKDIR /app
COPY gradlew *.gradle.kts ./
COPY gradle gradle
COPY packages packages
COPY apps/receiver apps/receiver
COPY apps/plugin apps/plugin
COPY apps/converter apps/converter
COPY tools/testworld tools/testworld
RUN ./gradlew --no-daemon -q :receiver:installDist :converter:installDist && mkdir data

FROM node:22-slim AS frontend
WORKDIR /app
COPY package.json ./
COPY --from=frontend-build /app/node_modules node_modules
COPY --from=frontend-build /app/apps/frontend/dist apps/frontend/dist
COPY apps/api/package.json apps/api/
COPY apps/api/src apps/api/src
COPY tools/setup tools/setup
COPY --from=frontend-build --chown=1000:1000 /app/data data
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 \
  FRONTEND_DIR=/app/apps/frontend/dist TILES_DIR=/app/data/tiles CACHE_DIR=/app/data/cache AREAS_FILE=/app/data/areas.geojson
USER 1000:1000
VOLUME /app/data
EXPOSE 8080
CMD ["node", "apps/api/src/server.ts"]

FROM eclipse-temurin:25-jre AS receiver
WORKDIR /app
COPY --from=java-build /app/apps/receiver/build/install/receiver receiver
COPY --from=java-build --chown=1000:1000 /app/data data
ENV HOST=0.0.0.0 ARCHIVE_DIR=/app/data/archive TILES_DIR=/app/data/tiles WORK_DIR=/app/data/work
USER 1000:1000
VOLUME /app/data
EXPOSE 8080
ENTRYPOINT ["receiver/bin/receiver"]

FROM eclipse-temurin:25-jre AS converter
WORKDIR /app
COPY --from=java-build /app/apps/converter/build/install/converter converter
COPY --from=java-build --chown=1000:1000 /app/data data
ENV HOST=0.0.0.0 ARCHIVE_DIR=/app/data/archive TILES_DIR=/app/data/tiles WORK_DIR=/app/data/work
USER 1000:1000
VOLUME /app/data
ENTRYPOINT ["converter/bin/converter"]
CMD ["serve", "/app/data/minecraft/client-26.3.jar"]
