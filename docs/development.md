# Development

You need [Java 25](https://adoptium.net) with `JAVA_HOME` set to it, [Node](https://nodejs.org) 22.18 or newer, 8 GB of memory and a few GB of disk space.

## Start the map

```bash
npm run try -- --accept-eula
```

This builds everything, generates a small Minecraft world of Brussels, converts it and starts the map. The first time takes about 10 minutes, later ones a few seconds. The textures come from the official Minecraft client, which it downloads from Mojang: read the [EULA](https://www.minecraft.net/eula) first.

Everything it makes is in `data/`, which Git ignores. Delete that folder to start over.

### Work on the page

With the data from above in place, this reloads the page on every change:

```bash
npm run dev
```

### With your own Minecraft server

`--live` starts the whole chain, from the plugin to the map. Start a database first:

```bash
docker run -d --name bte-earth-db -e POSTGRES_USER=bte -e POSTGRES_PASSWORD=bte -p 127.0.0.1:5433:5432 postgres:16
```

```bash
npm run try -- --accept-eula --live
```

It prints what to put in the plugin's `config.yml`. An ordinary new world works.

### Convert a real world

```bash
./gradlew :converter:installDist
```

```bash
apps/converter/build/install/converter/bin/converter PATH/TO/WORLD data/tiles data/minecraft/client-26.3.jar
```

Put resource packs before the client, the most important first. `--region X,Z` converts a single region file.

## Check your change

CI runs these for every pull request:

| Command                        | What it does                                              |
| ------------------------------ | --------------------------------------------------------- |
| `npm run lint`                 | Formatting and ESLint; `npm run format` fixes what it can |
| `npm run check`                | Types                                                     |
| `npm test`                     | Tests of the web server                                   |
| `./gradlew spotlessCheck test` | Formatting and tests of everything in Java                |

Some Java tests need a database and are skipped without one. They **delete everything in it**, so give them their own:

```bash
docker exec bte-earth-db createdb -U bte test
```

```bash
TEST_DATABASE_URL='jdbc:postgresql://127.0.0.1:5433/test?user=bte&password=bte' ./gradlew test
```

### In a browser

The scripts in `tools/checks` use a running map like a visitor. Set `URL` if it isn't at `http://localhost:5173/`. Install their browser once:

```bash
npx playwright install chromium
```

| Script                                                     | What it checks                                                                                                   |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `check-ui.mjs [PART...]`                                   | The page with fingers and with a mouse. Parts are at the bottom of the file, such as `mouse`, `roads` or `gaps`. |
| `check-search.mjs`, `check-players.mjs`, `check-warps.mjs` | Those features                                                                                                   |
| `check-tiles.mjs`, `check-position.mjs`                    | Converted tiles in `data/tiles`: their faces, and whether they are in the right place                            |
| `check-refresh.mjs`, `check-live.mjs`                      | Whether an open map shows changes                                                                                |
| `check-loading.mjs`, `check-scale.mjs`                     | How fast the map gets sharp, and what one browser downloads                                                      |
| `load-visitors.mjs`                                        | Many visitors at once. Only use it on servers you own.                                                           |

`tools/dev/screenshot.mjs` takes a picture of any place.

## Good to know

- **Tiles look different after your change?** Raise `RENDERER_VERSION` in `LiveConverter`. Every map then converts itself again.
- **Changed what the web server sends for ground, borders, roads or names?** Change its address too: browsers keep the old files for a month.
- **A new source of data?** Add it to `apps/frontend/src/ui/credits.ts` and [THIRD_PARTY.md](../THIRD_PARTY.md).
- **Another plugin with warps?** Implement `WarpSource` like `EssentialsWarps`, and add it to `WarpReporter.find`. The rest works without changes.
- `testworld sync` stands in for a Minecraft server with the plugin:

  ```bash
  tools/testworld/build/install/testworld/bin/testworld sync data/testworld/world data/live/state http://127.0.0.1:8080 TOKEN
  ```
