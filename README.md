# BTE Earth

A 3D globe showing everything built by BuildTheEarth teams. Minecraft servers send their saved chunks through a plugin, a worker turns them into 3D tiles, and the globe shows them at their real place on Earth. For now it is tested with a **generated test world** made from map data, not a team's world.

| Folder | What it does |
| --- | --- |
| `projection/` | BTE coordinates to real-world coordinates and back |
| `sync/` | Finds, strips and uploads changed chunks; shared by the plugin and the services |
| `plugin/` | The Paper plugin that teams install |
| `store/` | PostgreSQL job queue and the chunk archive |
| `ingest/` | Receives chunks from the plugins |
| `worker/` | Converts chunks into 3D Tiles with four levels of detail |
| `web/` | The globe (CesiumJS), with toggleable layers |
| `testworld/` | Generates a Minecraft world and resource pack to test with |
| `tools/` | Downloads test data, checks tiles, takes screenshots |

## Run it

Needs Java 25 (set `JAVA_HOME` to it) and Node 22 or newer.

```bash
(cd tools && npm install && node fetch-fixtures.mjs 20261223)
```
```bash
./gradlew :testworld:installDist :worker:installDist && testworld/build/install/testworld/bin/testworld data/fixtures data/testworld
```
```bash
worker/build/install/worker/bin/worker data/testworld/world data/tiles data/testworld/resourcepack
```
```bash
(cd web && npm install && npm run dev)
```

The date passed to `fetch-fixtures.mjs` is a Protomaps daily build; old builds are removed, so use a recent one.

To convert a real world, pass its folder instead of `data/testworld/world`, and list its resource packs from highest to lowest priority after the output folder. `--region X,Z` converts a single region file. Minecraft 1.13 and newer are supported.

## Run the live system

Needs PostgreSQL 16. The upload service and the worker share a database, and both need the archive folder.

| Variable | Used by | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | both | such as `jdbc:postgresql://127.0.0.1/bte?user=bte&password=...` |
| `ARCHIVE_DIR` | both | uploaded chunks, kept as normal Minecraft worlds |
| `TILES_DIR` | worker | finished tiles, to be served to browsers (`data/tiles` for the dev server) |
| `WORK_DIR` | worker | intermediate data that saves work on later changes |
| `HOST`, `PORT` | ingest | default `127.0.0.1` and `8080`; put a proxy with HTTPS in front |
| `THREADS` | worker | default: all cores |

```bash
./gradlew :ingest:installDist :worker:installDist :plugin:jar
```
```bash
ingest/build/install/ingest/bin/ingest
```
```bash
worker/build/install/worker/bin/worker serve RESOURCE_PACK...
```

`ingest add-server NAME` prints a token for a team server, `ingest revoke-server NAME` blocks it, and `ingest convert-again` rebuilds every tile, for example after `WORK_DIR` was lost or the renderer changed.

Teams put `plugin/build/libs/BteEarth.jar` in their plugins folder, fill in `plugins/BteEarth/config.yml` and run `/bteearth reload`. `/bteearth` shows the status. The plugin only reads saved region files, and removes container contents, signs, command blocks and entities before anything is sent.

Without a Minecraft server, this stands in for one:

```bash
testworld/build/install/testworld/bin/testworld sync data/testworld/world data/live/state http://127.0.0.1:8080 TOKEN
```

## Check it

```bash
./gradlew test
```
```bash
(cd tools && node check-tiles.mjs && node check-position.mjs)
```

The pipeline test only runs when `TEST_DATABASE_URL` points at an empty throwaway database, because it deletes the tables in it.

`check-tiles` decodes every tile with the official decoder. `check-position` takes tiles back to block coordinates with a separate projection library and checks they land on the block grid. Both expect a direct conversion, not the output of `worker serve`. With the live system, fake server and dev server running, `check-live` raises a tower and times how long the open map takes to show it.

## Hosting tiles

`tiles/*.glb` files are stored gzipped and must be served with `Content-Encoding: gzip`. Everything except `manifest.json` has its content hash in its name and can be cached forever.
