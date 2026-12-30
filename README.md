# BTE Earth

A 3D globe showing everything built by BuildTheEarth teams. Minecraft servers send their saved chunks through a plugin, a worker turns them into 3D tiles, and the globe shows them at their real place on Earth. For now it is tested with a **generated test world** made from map data, not a team's world.

| Folder                                            | What it does                                                                                |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `apps/web/`                                       | The globe (CesiumJS), with toggleable layers; draws the planet between the builds as blocks |
| `apps/api/`                                       | Web server for the page, the tiles, the planet's ground data and the layers                 |
| `apps/plugin/`                                    | The Paper plugin that teams install                                                         |
| `apps/ingest/`                                    | Receives chunks from the plugins                                                            |
| `apps/worker/`                                    | Converts chunks into 3D tiles                                                               |
| `packages/projection/`                            | BTE coordinates to real-world coordinates and back                                          |
| `packages/sync/`                                  | Finds, strips and uploads changed chunks; shared by the plugin and the services             |
| `packages/store/`                                 | PostgreSQL job queue and the chunk archive                                                  |
| `tools/setup/`                                    | Downloads Minecraft's textures and team borders for a new installation                      |
| `tools/dev/`, `tools/checks/`, `tools/testworld/` | Everything for development: one-command start, checks, a generated Minecraft world          |

## Try it on your own computer

Needs [Java 25](https://adoptium.net), [Node](https://nodejs.org) 22.18 or newer, 8 GB of memory and a few GB of disk space. The first start downloads the official Minecraft client for its textures; read the [EULA](https://www.minecraft.net/eula) first.

```bash
node tools/dev/try.mjs --accept-eula
```

The first start takes about 10 minutes, later ones a few seconds. It ends with a link to a generated piece of Brussels. Ctrl+C stops it.

To see your own building appear on the map, start a database with [Docker](https://www.docker.com) and add `--live`. Stop the first command before.

```bash
docker run -d --name bte-earth-db -e POSTGRES_USER=bte -e POSTGRES_PASSWORD=bte -p 127.0.0.1:5433:5432 postgres:16
```

```bash
node tools/dev/try.mjs --accept-eula --live
```

It prints what to put in the config of a Paper server (1.21.8 or newer) on the same computer. An ordinary new world works. `DATABASE_URL` uses another database. Everything it makes is in `data/try`; to start over, delete that folder and the database together.

## Run it step by step

Needs Java 25 (set `JAVA_HOME` to it) and Node 22.18 or newer.

```bash
npm install && node tools/dev/fetch-fixtures.mjs 20261223
```

```bash
./gradlew :testworld:installDist :worker:installDist && tools/testworld/build/install/testworld/bin/testworld data/fixtures data/testworld
```

The look of the blocks comes from the official Minecraft client. This downloads it from Mojang into the ignored `data/` folder; it must never be added to the repository. Read the [EULA](https://www.minecraft.net/eula) first.

```bash
node tools/setup/fetch-minecraft.mjs --accept-eula
```

```bash
apps/worker/build/install/worker/bin/worker data/testworld/world data/tiles data/minecraft/client-26.3.jar
```

Prepare the zoomed-out view of the planet once. This reads a small part of about 2,650 files and takes a few minutes:

```bash
npm run overview --workspace apps/api
```

Prepare the list of towns for search. Run it again now and then for newer data:

```bash
npm run places --workspace apps/api
```

```bash
npm run dev
```

The date passed to `fetch-fixtures.mjs` is a Protomaps daily build; old builds are removed, so use a recent one.

To convert a real world, pass its folder instead of `data/testworld/world`, and list its resource packs from highest to lowest priority after the output folder, with the Minecraft client last. `--region X,Z` converts a single region file. Minecraft 1.13 and newer are supported.

## Run it with Docker

GitHub builds an image of each service on every push to `main` and puts it in its container registry: `ghcr.io/kyanvde/bte-earth/web`, `/ingest` and `/worker`, for Intel, AMD and ARM machines. All three get the same version number, such as `0.1.0`; `latest` is the newest. The images contain nothing from Mojang; the setup below downloads the client onto your server.

While the images are private, sign in first with a [classic personal access token](https://github.com/settings/tokens) that has `read:packages`, as the password:

```bash
docker login ghcr.io -u YOUR_GITHUB_NAME
```

Put [compose.yaml](deploy/compose.yaml) in a folder on the server, with a file `.env` next to it. Read the [EULA](https://www.minecraft.net/eula) before you accept it there:

```
DB_PASSWORD=a long random password of letters and digits
MINECRAFT_EULA=true
VERSION=0.1.0
```

`VERSION` is the version to run; without it you get `latest`. Prepare the data once, about 10 minutes, and start:

```bash
docker compose run --rm setup
```

```bash
docker compose up -d
```

```bash
docker compose exec ingest ingest/bin/ingest set-areas data/areas.geojson
```

The map is on `127.0.0.1:8080` and the upload service for the plugins on `127.0.0.1:8090` (`WEB_PORT` and `INGEST_PORT` change that). Put a proxy with HTTPS in front of both. This prints the token for a team's server:

```bash
docker compose exec ingest ingest/bin/ingest add-server NAME
```

Update by raising `VERSION`, then `docker compose pull` and `docker compose up -d`. Everything is kept in the volumes `data` and `db`. For worlds of several TB, bind the `data` volume to a folder on a large disk that user 1000 may write to.

The converter may use 6 GB of memory and the upload service 2 GB; `JAVA_OPTS=-Xmx...` changes that.

### Versions

| Number    | Goes up for                                    | How                                  |
| --------- | ---------------------------------------------- | ------------------------------------ |
| **0**.1.0 | A change that needs work by hand on the server | `RELEASE` in the workflow            |
| 0.**1**.0 | A new feature                                  | `RELEASE` in the workflow            |
| 0.1.**0** | Everything else                                | by itself, with every push to `main` |

`RELEASE` is in `.github/workflows/images.yml`. The last number starts at 0 again when it changes. Changes to only `.md` files give no new version. Every published version is also a [release](https://github.com/kyanvde/bte-earth/releases) in this repository, with the plugin `BteEarth.jar` that belongs to it. The plugin also has a version of its own, in `apps/plugin/src/main/resources/plugin.yml`: raise it by hand whenever `plugin` or `sync` changes, because that is the one that servers show.

## Run the live system

Needs PostgreSQL 16. The upload service and the worker share a database, and both need the archive folder.

| Variable       | Used by | Meaning                                                                    |
| -------------- | ------- | -------------------------------------------------------------------------- |
| `DATABASE_URL` | both    | such as `jdbc:postgresql://127.0.0.1/bte?user=bte&password=...`            |
| `ARCHIVE_DIR`  | both    | uploaded chunks, kept as normal Minecraft worlds                           |
| `TILES_DIR`    | worker  | finished tiles, to be served to browsers (`data/tiles` for the dev server) |
| `WORK_DIR`     | worker  | intermediate data that saves work on later changes                         |
| `HOST`, `PORT` | ingest  | default `127.0.0.1` and `8080`; put a proxy with HTTPS in front            |
| `THREADS`      | worker  | default: all cores                                                         |

```bash
./gradlew :ingest:installDist :worker:installDist :plugin:jar
```

```bash
apps/ingest/build/install/ingest/bin/ingest
```

```bash
apps/worker/build/install/worker/bin/worker serve RESOURCE_PACK...
```

### Team areas

Where worlds overlap, each chunk comes from the team that owns the land. If that team has no chunk there, the next team's is shown.

```bash
node tools/setup/build-areas.mjs
```

```bash
apps/ingest/build/install/ingest/bin/ingest set-areas data/areas.geojson
```

```bash
apps/ingest/build/install/ingest/bin/ingest set-team SERVER_NAME TEAM_ID
```

`TEAM_ID` is the team's `id` in the BTE API. Areas follow the country codes in that API, with borders from OpenStreetMap. Where areas overlap the smallest wins, so a city beats its state and a state beats its country. `tools/setup/area-overrides.json` holds exceptions, including areas drawn by hand, which beat everything. After either command only the overlapping places are converted again.

### Other commands

`ingest add-server NAME` prints a token for a team server, `ingest revoke-server NAME` blocks it, and `ingest convert-again` rebuilds every tile, for example after `WORK_DIR` was lost or the renderer changed.

Teams put `BteEarth.jar`, from the latest release or built with `./gradlew :plugin:jar` in `apps/plugin/build/libs`, in their plugins folder, fill in `plugins/BteEarth/config.yml` and run `/bteearth reload`. `/bteearth` shows the status. The plugin only reads saved region files, and removes container contents, signs, command blocks and entities before anything is sent. Of a player head, only the name of its picture on Mojang's server is sent, not whose head it is.

Without a Minecraft server, this stands in for one:

```bash
tools/testworld/build/install/testworld/bin/testworld sync data/testworld/world data/live/state http://127.0.0.1:8080 TOKEN
```

### Serve the map

```bash
npm run build
```

```bash
TILES_DIR=data/tiles CACHE_DIR=data/cache WEB_DIR=apps/web/dist node apps/api/src/server.ts
```

It listens on `127.0.0.1:8080`; change that with `HOST` and `PORT`. It runs two processes of about 650 MB each; `PROCESSES` changes that. Put nginx in front with [deploy/nginx.conf](deploy/nginx.conf): it adds HTTPS and sends the builds straight from disk. `CACHE_DIR` must contain the overview made above and grows as visitors look around. Once a day, what was used least recently is deleted if that part is over `CACHE_GB` (50 unless set).

Before opening the map to the public, and now and then after that, make the ground around all builds and claims ahead of time. Otherwise the first visitor to a region waits for downloads. This takes roughly half an hour and 1 GB, and can be stopped and started again:

```bash
CACHE_DIR=$PWD/data/cache TILES_DIR=$PWD/data/tiles npm run prepare-ground --workspace apps/api
```

### Warps

The plugin (0.7.0 or newer) sends the warps of EssentialsX in the listed worlds, and the web server gets them from the address next to `PLAYERS_URL`: `/v1/warps` instead of `/v1/players`. Update the upload service before the plugins.

- Changes are on the map within about 7 minutes. Warps stay there while a server is offline.
- Everyone can see them on the map, also warps that need a permission in the game. Teams can leave some out with `warps.hide` in `config.yml`, or all of them with `warps.show`.
- To show the warps of another plugin, implement `WarpSource` (`EssentialsWarps` is an example) and list it in `WarpReporter.find`. Each warp has a name, a place, its source and the command that leads there, so the rest works without changes.

### Players

Set `PLAYERS_URL` to the upload service's list, such as `http://127.0.0.1:8080/v1/players`, for the web server or `npm run dev` to show who is online. Give the web server its own `PORT`, because both services use 8080 by default.

- Positions are shown 10 seconds late by default. The plugin holds newer ones back.
- Players are shown unless they use `/bteearth hide`; `/bteearth show` undoes that. Both are for everyone and apply to that server only. Players are told about this once.
- Vanished, invisible and spectating players and those in unlisted worlds are never sent. Teams can turn the layer off with `players.show` in `config.yml`; it is on in a new configuration.
- The upload service from 0.3.8 and 0.3.9 only takes players from plugin 0.5. Newer ones take them from every plugin, so update the upload service before the plugins.
- Positions are only kept in memory and are forgotten 20 seconds after a server goes silent. Names, skins and positions are public while shown; player ids are never sent.
- The web server downloads skins from Mojang and keeps them in `CACHE_DIR`.
- The button with the builder's face lists everyone online with their country and its flag, and flies to who is chosen. The country is worked out by the web server from the position, using borders that are right to about a kilometre.

### Search and place links

- While typing, search suggests towns, regions, countries, claims by name, players and coordinates, including a pasted `/tpll` command. Towns, regions and countries need the `places.gz` made by `npm run places` in `CACHE_DIR`. A file made before regions were added keeps working; make it again to get them.
- "Search everywhere" also finds streets, addresses and buildings, and a selected country, region or town gets its outline. Both come from [Nominatim](https://nominatim.org), OpenStreetMap's search: what visitors look for this way is sent to it by our server, without their address. The free service allows [one question per second](https://operations.osmfoundation.org/policies/nominatim/), so questions queue and answers are kept for 60 days in `CACHE_DIR`.
- Nominatim asks for a `GEOCODER_AGENT` that says who you are, such as `my-map/1.0 (admin@example.org)`. Set it before the map is public. `GEOCODER_URL` points to another server, for example your own; empty turns this part off.
- Recent searches are kept in the visitor's browser only.
- Clicking the map shows the claim there, a `/tpll` command, and the build team with its server address. The team needs `AREAS_FILE` for the web server, such as `data/areas.geojson`. It is the same file given to `ingest set-areas`, so replace both together.
- Claims, team names and addresses come from the BTE API and are refreshed every 1 to 6 hours. If the API is down, the last copy is used.
- Each process of the web server uses about 650 MB of memory, mostly for borders and town names.

### Monitoring

The monitor looks at everything once a minute, tells a Discord channel when something breaks and when it works again, and serves a status page for staff. Run it beside the other services, and better on another machine that can reach the database.

```bash
STATUS_PASSWORD=... WEB_URL=https://... DISCORD_WEBHOOK=https://discord.com/api/webhooks/... apps/ingest/build/install/ingest/bin/ingest monitor
```

| Variable                               | Meaning                                                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`                         | the same as for the other services                                                                           |
| `STATUS_PASSWORD`                      | required; the status page accepts any user name with it                                                      |
| `HOST`, `PORT`                         | of the status page, default `127.0.0.1` and `8081`; put a proxy with HTTPS in front                          |
| `INGEST_URL`                           | the upload service, default `http://127.0.0.1:8080`                                                          |
| `WEB_URL`                              | the website; without it the website is not checked                                                           |
| `DISCORD_WEBHOOK`                      | made in the channel's settings under Integrations; without it problems only show on the page. Keep it secret |
| `ARCHIVE_DIR`, `TILES_DIR`, `WORK_DIR` | folders whose disk space is watched                                                                          |
| `PING_URL`                             | called after every round, for a service such as healthchecks.io that warns when the monitor itself stops     |

- It reports: a service, the website or the database that does not answer; a converter that stopped or is stuck; recent edits that wait longer than 10 minutes; tiles that failed 8 times; a team server that is silent for 15 minutes, cannot sync or has unreadable chunks; a disk with less than 10% or 100 GB free, whichever is smaller; claims or teams that could not be refreshed for a day; and missing search, area or overview files.
- A problem must last two rounds before it is announced. Unsolved ones are repeated daily, except silent or failing team servers.
- Servers need plugin 0.4.0 to show their own problems, and 0.5.0 to show the pictures of player heads. Update the upload service before the plugins. `ingest revoke-server NAME` stops watching a server that is gone for good.
- `/api/health` on the website lists what visitors are missing. It is public and holds no secrets.

### Metrics

With `METRICS_PORT` set, the web server, the upload service and the converter each serve `/metrics` for [Prometheus](https://prometheus.io) on that port, on the same `HOST`. Without it they serve and count nothing. **Keep the port private**: the numbers include the names of servers and worlds.

| Service | Numbers                                                                                                                                                        |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| web     | requests, bytes and waiting times by kind (`page`, `builds`, `ground`, ...), size of the cache, age of the BTE API's data, number of problems in `/api/health` |
| ingest  | the queue, failed tiles, the converter's heartbeat, uploads, every server and world, players per server, sizes of the database and data folders                |
| worker  | converted tiles, how long that took, failures                                                                                                                  |

Every number explains itself in a `# HELP` line. Both Java services also show their memory. The converter shows nothing until it has read its textures.

## Check it

```bash
./gradlew test
```

```bash
npm test
```

```bash
node tools/checks/check-tiles.mjs && node tools/checks/check-position.mjs
```

The pipeline and monitor tests only run when `TEST_DATABASE_URL` points at an empty throwaway database, because they delete the tables in it.

`check-tiles` reads every tile like the map does and checks its faces and the lists of tiles. `check-position` takes tiles back to block coordinates with a separate projection library and checks they land on the block grid. Both expect a direct conversion, not the output of `worker serve`. `check-ui` uses the page with fingers on a phone and with a mouse and keyboard. `check-ui generated` checks that made-up ground can be told apart. `check-search` uses search and place links in the page. `check-players` tests the players layer against the page with a made-up list. With the live system, fake server and page running, `check-live` raises a tower and times how long the open map takes to show it.

### Load tests

Only run these against servers you own.

```bash
node tools/checks/load-visitors.mjs http://127.0.0.1:8080 400 30
```

```bash
node tools/checks/check-scale.mjs http://127.0.0.1:8080
```

```bash
node tools/checks/check-loading.mjs http://127.0.0.1:8080 50 40
```

```bash
tools/testworld/build/install/testworld/bin/testworld load data/testworld/world http://127.0.0.1:8080 30 FILE_WITH_ONE_TOKEN_PER_LINE
```

`load-visitors` acts like many people using the map and reports how long they wait. `check-scale` reports what one browser downloads and how much memory it needs. `check-loading` measures how long the map takes to get sharp on a line of 50 Mbit/s with 40 ms delay. `testworld load` acts like many servers doing their first sync while people build; it fills the map with copies, so use an empty database.

## Data credits

Countries of players: [Natural Earth](https://www.naturalearthdata.com), public domain. Flags: [flag-icons](https://github.com/lipis/flag-icons), MIT. Elevation: Mapzen terrain tiles. Land cover: © ESA WorldCover project 2021, contains modified Copernicus Sentinel data (2021), CC BY 4.0. Towns: [GeoNames](https://www.geonames.org), CC BY 4.0. Borders, roads, street names and place names: © OpenStreetMap contributors, ODbL, through [OpenMapTiles](https://openmaptiles.org) and [OpenFreeMap](https://openfreemap.org). Block textures belong to Mojang.

## Hosting tiles

`tiles/*/*.tile` files are stored gzipped and must be served with `Content-Encoding: gzip`. Everything except `manifest.json` has its content hash in its name and can be cached forever. A CDN in front saves most of the bandwidth; some only cache known file types, so tell it to cache `/tiles/`, `/land/`, `/api/borders/`, `/api/roads/`, `/api/names/`, `/api/places/`, `/api/spots/`, `/api/heads/` and `/api/claims/` as well, and to follow the `Cache-Control` headers.
