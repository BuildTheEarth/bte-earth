# BTE Earth

A 3D globe showing everything built by BuildTheEarth teams. This is the first prototype: it converts Minecraft worlds into 3D tiles and shows them at their real place on Earth. It uses a **generated test world** made from map data, not a team's world.

| Folder | What it does |
| --- | --- |
| `projection/` | BTE coordinates to real-world coordinates and back |
| `worker/` | Converts region files into 3D Tiles with four levels of detail |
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

## Check it

```bash
./gradlew test
```
```bash
(cd tools && node check-tiles.mjs && node check-position.mjs)
```

`check-tiles` decodes every tile with the official decoder. `check-position` takes tiles back to block coordinates with a separate projection library and checks they land on the block grid.

## Hosting tiles

`tiles/*.glb` files are stored gzipped and must be served with `Content-Encoding: gzip`. Everything except `manifest.json` has its content hash in its name and can be cached forever.
