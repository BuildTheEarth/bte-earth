# Progress

Plan: https://claude.ai/artifact/AHsh9pLixRiHuTUwLR3X6y

## Phase 1: one area on the globe

Done: projection, test world, converter, globe, claims and roads layers, tile and position checks.

Measured on the generated test world (4 threads, one 512 x 512 block region each):

| Area   | MB/km2, all levels | Core-seconds/km2 |
| ------ | ------------------ | ---------------- |
| City   | 23.3               | 72               |
| Suburb | 11.9               | 68               |
| Forest | 18.9               | 89               |
| Flat   | 3.9                | 47               |

These include start-up. Converting all seven regions in one run took 33 core-seconds/km2.
Real builds have interiors and more detailed blocks, so expect larger numbers.

Not done:

- 30 fps on a mid-range laptop is not measured; the development machine has no graphics card. A street view draws about 1.9 million triangles.
- No real team world or height datapack has been tried.
- Live refresh swaps only the changed cell (`tools/checks/check-refresh.mjs`, needs the dev server); not tried with a really re-converted world.
- Generated ground fills everything the worlds leave open, also inside a tile: the page reads where chunks are from each cell's picture from above (`shapeOf` in `apps/web/src/ground.worker.ts`), so worlds need no new conversion. Next to builds it reaches 64 blocks further down, in case they are lower. It is made again only when a build's outline changes. `AT=lon,lat node tools/checks/check-ui.mjs gaps` checks a place at the edge of a world.

## Phase 2: one team, automatic

Done: plugin, upload service, chunk archive, job queue, incremental conversion, live updates in open browsers.

- The live pipeline gives exactly the same tiles as a direct conversion, also after an edit, a moved world and a deleted region (`PipelineTest`).
- A change showed in an open browser 14 s after the region file was saved, with the fake server checking every 5 s. The plugin checks every 60 s by default, so expect up to about 1.5 minutes.
- Seven regions synced and converted from scratch in under a minute.

Not done:

- Chunks from before Minecraft 1.18 are passed on with less stripping; this path has no test.

Choice: browsers check the small manifest every 15 s instead of holding a connection open. It works through any CDN and needs no extra service.

### On real Paper servers

Tested on Paper 1.21.8 (build 60) and 26.3 (build 278), with the generated Belgian world and terrain made by the server.

- Both world folder layouts are found.
- Minecraft 26.3 stores block names in a new way, which made every chunk it saved unreadable for the plugin. Fixed; chunks are archived in the older form. Versions between 1.21.8 and 26.3 were not run.
- Tick times with 400 mobs, idle against re-sending about 4,100 chunks without speed limits (median of five 5 s samples):

| Server | P50 idle / sync | P95 idle / sync | P99 idle / sync |
| ------ | --------------- | --------------- | --------------- |
| 1.21.8 | 1.3 / 1.3 ms    | 1.9 / 2.0 ms    | 2.3 / 4.1 ms    |
| 26.3   | 1.2 / 1.2 ms    | 1.8 / 1.9 ms    | 2.6 / 5.6 ms    |

- Text in chests, signs, command blocks and entity names was in the server's files and not in the archive.
- Edits made while the map was down arrive once it is back. An edit saved just before a killed server arrives after its restart.
- With the default settings and only Paper's own autosave, one edit took 182 s to reach the archive. Paper saves chunks about every 5 minutes, so expect up to roughly 6 minutes.
- A brand-new world has no files when the plugin starts. The plugin used to give up on it until a reload; it now starts once the server saves the world. Checked on 1.21.8; the test library cannot test it.
- `/bteearth` and the log now say when chunks cannot be read. Before, they were skipped silently.
- Chunks that have no place on Earth, such as a lobby at block 0, 0, are left out instead of failing.

Not tried: real players online, other plugins such as WorldEdit or Multiverse, a height datapack, Folia, worlds of realistic size.

## Interface

- White sheets are for reading (search, place card); the dark view buttons act on the map. The first one opens a sheet with a switch per layer. The lower edge of the search box shows loading. Icons are our own pixel drawings in `apps/web/src/icons.ts`, not Mojang's.
- On phones the place card is a sheet that can be swiped down, and the map moves so the place stays visible above it.
- Phones load coarser builds, keep less in memory and skip edge smoothing. On any device, detail drops while the map runs below 24 fps and comes back above 45 fps.
- Tested with emulated phones only (390 and 320 pixels wide, and on its side). Not tried: real phones, Safari, battery use, screen readers.

## Monitoring

- `ingest monitor` checks every service once a minute, tells Discord about problems and serves a status page. README lists what it reports.
- The plugin (0.4.0) reports its version, first sync, unreadable chunks and its last problem every minute. The worker leaves a heartbeat in the database.
- The three services count for Prometheus when `METRICS_PORT` is set (`Metrics.java`, `MapMetrics.java`, `apps/api/src/metrics.ts`). The port is separate, because a proxy forwards everything on the normal one. Slow numbers are not measured for every call: tiles are counted every 5 minutes, folders about once an hour.
- Tested by breaking each part on purpose, with a stand-in for Discord. Not tried: a real Discord channel, or weeks of running.

## Load test

Everything ran on one machine with 4 cores, including the tools that made the load, so expect better numbers on real hardware. The planet-sized world had 20,000 cells of 4 x 4 km, made of copies of the test tiles.

|                                                       | Before                                       | After                                                  |
| ----------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------ |
| Opening the planet                                    | 20,029 requests, 181 MB, 1,675 MB of memory  | 177 requests, 2.8 MB, 19 MB of memory                  |
| 400 visitors arriving at once (after: with nginx)     | page complete after 6.9 s, slowest 5% 12.7 s | 1.5 s, slowest 5% 2.3 s                                |
| 1,000 visitors arriving at once (with nginx)          | not tried                                    | 5.7 s, slowest 5% 9.3 s; no failures, 3,700 requests/s |
| Finding overlaps after a world of 500,000 tiles moves | more than 45 s                               | 3 s                                                    |

- The world is published in groups of 32 x 32 cells. Browsers draw blocks within 12 km of the camera, and within 16 km from high up, so that they fill the screen until all of them give way to the picture on the ground at 10 to 11.5 km.
- Seen from above, detail goes by the depth into the screen and not by the distance to the camera, and tiles that are about as near as the highest build all get the same (`select` in `apps/web/src/world.ts`). Otherwise the middle of the screen is sharper than the edges, with sharper patches around tall buildings. Looking to the side it goes by distance, or turning around would change everything. `node tools/checks/check-ui.mjs even` checks it.
- Farther away builds are part of the picture on the ground: the pictures of cells (8 blocks per pixel) up to level 11, those of 8 x 8 cells (64 blocks) for levels 9 and 10, the small pictures of cells (256 blocks) for level 8, those of whole groups (1024 blocks) for levels 6 and 7, and one colour per cell for the whole planet. The one for the whole planet is at most 10 minutes old.
- Those of 8 x 8 cells and of groups (`FarPictures`) are averages made from the pictures of cells whenever a group is published, only for what changed, so they need no conversion: 1,133 cells took 0.7 s, and 0.03 s when nothing had changed. The page averages them further to the scale of each map tile (`apps/web/src/far.ts`, about 23 ms per tile in the background). A pixel that is only partly built is partly see-through. Maps from older versions keep working with the pictures they have, and get the new ones when the converter starts.
- Builds are spread over 4,096 folders, because one folder cannot hold the tens of millions of files a planet needs.
- The web server kept a file open for every visitor who left during a download, and would have stopped working after some thousands. Fixed.
- 20 servers doing their first sync at once: 5,000 to 6,000 chunks/s, nothing refused. The converter handles about 15 tiles/s (0.24 km2/s, 16 core-seconds/km2) on 4 cores, so a first sync waits for processors: about 4.5 core-hours per 1,000 km2, more for detailed builds. New edits go first and waited at most 25 s during this.
- With 10 million waiting tiles the converter finds its next work in 1 ms and a round of the monitor takes 0.6 s.
- The internet connection is the next limit. A visitor who keeps moving used 2 to 3 Mbit/s here, so 1 Gbit/s serves roughly 400 of them without a CDN.

- An edit still reaches an open map in about 15 s (`tools/checks/check-live.mjs`).

`tools/dev/try.mjs` sets everything up on one computer. Both modes were run from a fresh clone on Linux, the live one with a real Paper 1.21.8 server; not on Windows or macOS, and not with the Docker database.

Not tried: `deploy/nginx.conf` with HTTPS and HTTP/2 (only plain HTTP), a world of terabytes on real disks, visitors over a real network, many hours of load.

## Heads

Player heads show their own picture, and zombie, skeleton, wither skeleton and creeper heads look like in the game.

- Until the camera comes within 90 m of a square with heads (50 m on phones), player heads show the game's usual player, and nothing is loaded for them. Then all pictures of that square come in one answer: 500 different heads were 13 kB.
- The web server gets each skin from Mojang once, and keeps only the part with the head (4 kB). It only does so for heads that are in a tile.
- With 8,000 heads on the screen, a frame took about a third longer (550 instead of 415 ms, drawn without a graphics card).
- After an update, the plugin reads all chunks again in the background and sends only those with player heads. The upload service has to be updated before the plugins, as an older one removes the pictures again.
- Mob heads in chunks that do not change need `ingest convert-again`.
- Not done: piglin and dragon heads keep their simple look. No real team world has been tried.

## Search and place links

- Search covers 162,648 towns in many languages and about 28,000 claims. Each search took 6 to 74 ms on this machine.
- Clicking the map gives the `/tpll` command, the team that owns the land, its server address and version, and a link to share.
- The BTE API's 553 showcases have no coordinates, so notable builds cannot be searched yet. Claims with photos come first instead.
- Regions and countries are in the same list, with names of countries in 27 languages. Their position there comes from their towns.
- Streets, addresses and outlines come from Nominatim (`apps/api/src/geocoder.ts`), only on request, because its rules forbid suggestions while typing. For a town in our list, the server picks the area that fits best: Gent is the town of Ghent, not its district. The outline is as fine as a full screen can show, and the view leaves out far islands.
- A selected area is in the link as its OpenStreetMap id, after the position. Names on the map can be clicked, and select the same areas.
- The address belongs to the team that owns the land. Where another team's chunks fill a gap, it is not the server the chunks came from.

## Camera

The camera stays out of the ground, walls and water (`keepOutOfGround` in `apps/web/src/limits.ts`). Cesium does this only for its own terrain and does not know our blocks. The next level face above the camera tells whether it is in something solid (`GpuTile.solidAt`), so it can still go below bridges and into rooms. It climbs over steps and slopes and stops at walls. Flights are left alone and corrected where they end. `node tools/checks/check-ui.mjs ground` checks it.

## Players layer

Faces and names of everyone online, toggleable, seen through buildings but not through the planet. Clicking one flies there.

The button with the builder's face opens a list of them (`apps/web/src/online.ts`), sorted by country, with a flag each and a filter from 9 players on. The web server adds the country (`apps/api/src/countries.ts`, Natural Earth); up to 20 km off a coast the nearest one counts, and further out a player is "At sea".

Players are shown unless they hide. Plugin 0.5 only showed those who agreed, which was undone in 0.6; whoever hid before 0.5 stays hidden, and players who got the message of 0.5 are told again.

Tested with a real game client on Paper 1.21.8 (plugin 0.3.0): a move shows on the server's list after 12 s, hiding and spectating take 3 s, and hidden players stay hidden. Browsers ask every 3 s on top. Automated tests cover vanished, invisible and lobby players, world offsets, bad lists and wrong tokens; `tools/checks/check-players.mjs` covers the page.

Not tried: Folia, Minecraft 26.3 with a player online, real vanish plugins, Bedrock players through Geyser, many players at once.

## Fast and seamless loading

The page has its own loader and renderer for blocks (`apps/web/src/world.ts`, `blocks.ts`); Cesium still draws the globe, the camera and the layers.

- Each place goes straight to the detail it needs, nearest first. Places left behind are dropped from the queue. Until something has arrived, the best known version is shown, and levels change into each other (see below).
- Tiles have their own format (`TileWriter`): 16 instead of 104 bytes per face on the graphics card, about half the download. There are six levels instead of four.
- The ground between the builds is made in the visitor's browser from one 21 KB file per square, which replaced two files of about 100 KB.
- The server prepares the next zoom level in quiet moments. The first visit to a region is still slower, because its data is downloaded then.
- Water is solid from afar, in the same colour as in the ground around the builds. Coarse cells have blended colours instead of the most common block (`CellGrid`): what one sees from above for the top, everything for the sides, on a white square of the texture picture. Blocks are at most two pixels wide there, so their textures were not visible anyway. To keep files small, neighbours that differ little get one colour: coarse tiles are 5% larger than with textures (exact colours: 50%), and all tiles together 1%.
- Each coarse cell also knows how much of its surface is water, and looks like water from a quarter on, so that streams of 3 blocks stay whole up to cells of 8 blocks (`CellGrid`).
- A map in the old format, or with blocks drawn by an older `RENDERER_VERSION`, is converted again by itself when the new converter starts; `tools/dev/try.mjs` does the same for the test world.

Measured with `tools/checks/check-loading.mjs` at 50 Mbit/s and 40 ms, without drawing, on a 4-core machine without a graphics card, before and after: opening the city 5.9 s and 4.1 s, moving 700 m 1.6 s and 0.9 to 2.0 s, a valley without builds 2.7 s and 1.0 to 2.0 s. A mountain region the server had never prepared: 14.8 s and 7.4 s.

Not tried: a real graphics card or phone. The software renderer needs about as long per frame as before.

### Changes of detail

- Finer blocks appear in the shape of the coarser ones they replace, dissolve in within 0.25 s and then grow into their own shape in 0.4 s. Going back, they shrink first. This happens in the vertex shader (`u_grow` in `blocks.ts`).
- Each square changes by itself, so one that is ready does not wait for another (`exchange` in `world.ts`).
- On the globe, a sharper picture fades in over the coarser one in 0.35 s (`soft.ts`). This hooks into private parts of Cesium, so check it after every Cesium update.
- The shape of the globe's ground still changes at once. With "reduce motion" switched on, blocks only dissolve.

## Caching

- Builds: names contain the content's hash, so browsers keep them for a year. Ground, borders, roads, names and skins: a month. Claims: half an hour, in fixed squares of about 25 km.
- The address of ground, borders, roads and names must change when their format does, because browsers keep the old files.
- `npm run prepare-ground` makes the ground around about 28,000 claims and all builds: some 32,000 squares, of which 1,800 took a minute. A complete run was not done yet.

## Borders layer

Countries, regions, provinces and municipalities, on by default, as quiet light lines: a full one for countries and dashes for the rest, so that they cannot be taken for roads. Regions fade in below 2,500 km, provinces below 260 km and municipalities below 30 km. The server takes them from OpenFreeMap's tiles when somebody looks, keeps them for 60 days and sends only the lines (`apps/api/src/borders.ts`). Borders at sea are left out. The source's "disputed" mark is not used, because it also covers undisputed borders such as Belgium and the Netherlands.

## Roads layer

Roads of the whole world with street names and road numbers, on by default. They look like those on Google's satellite view: thin and white, with the ground shining through.

- The server takes them from OpenFreeMap's tiles when somebody looks and keeps them for 60 days: `/api/roads/` has the lines and `/api/names/` the names (`apps/api/src/roads.ts`).
- The page draws them into a picture for each square of blocks and each map tile of the globe, in the background threads (`roadpaint.ts`), and the block shader paints that on the ground. So they follow every step, and stay in place while the detail changes. Roofs are left out: what stands clearly higher than the lowest block within 4 m counts as one.
- All white, with motorways and trunk roads a little warmer. Each kind fades in once the ground is close enough that they do not cover it (`from` in `roadpaint.ts`), and is as dense on blocks as on the globe behind them. Widths are typical for the kind of road, because the source has no real ones, so they do not match every built street exactly.
- Names are written over the map (`names.ts`), along the street, always upright and never over each other. They are not hidden behind buildings. Of names in two languages, such as "Rue Neuve - Nieuwstraat", the first is shown.
- With roads on, each square takes up to 1.4 MB more graphics memory (0.35 MB on phones).

## Place names layer

Countries, regions, cities, towns, villages, suburbs and hamlets, in one layer with the borders (`borders.ts`), on by default. They share the canvas and the rules of the street names, so nothing overlaps, and win over them (`names.ts`, `/api/places/`). Each kind shows between two heights: a city's name leaves below 1.5 km, where it would cover the builds. Names are in English where OpenStreetMap has one, such as Ghent. When another map tile takes over, a name carries on without a blink.

The same layer shows water, parks, airports, stations, metro stations, sights, hospitals and universities, and mountains, with a small icon (`packSpots` in `apps/api/src/roads.ts`, `/api/spots/`). At most the 4 to 16 most important of each kind per map tile are sent, and no shops or restaurants. At most 60 names are on the screen at once.

## Warps layer

Places to teleport to, on by default (`apps/web/src/warps.ts`). They are drawn by `names.ts` among the names of places: after cities and towns, before everything else. A warp has a small portal with its name, only the portal where there is no room for the name, and otherwise a dot, so that none is missed. The dots leave between 500 and 900 km. A click opens a card with the command. `node tools/checks/check-warps.mjs` checks it with made-up warps. Tested with EssentialsX 2.21.2 on Paper 1.21.8.

## The planet from far away

- The ground that no team sent has the flat colours of a paper map by land cover, and no trees (`SHADES` in `apps/web/src/generated.ts`). From space the planet has natural colours. Between 2,000 and 6,000 km the paper map fades by the height of the camera (`paperAt`), so the whole view changes evenly: both are complete pictures on top of each other (`apps/web/src/terrain.ts`), and the one that cannot be seen is not loaded. After a quick zoom, the fade waits until both are there.
- The layer "Generated terrain", off by default, shows it as Minecraft terrain instead, with grass, trees and fields, at any height. Selecting a place without chunks tells that the ground was made by the map. `node tools/checks/check-ui.mjs generated` checks it.
- Clouds with their shadows always drift around the planet (`apps/web/src/clouds.ts`). They fade out between 9,000 and 3,000 km. The picture is made up, not today's weather: `node tools/dev/make-clouds.mjs` draws it, with storms, clear deserts and clouds over the poles.
- The planet stays upright and the poles stay near its edge (`apps/web/src/limits.ts`): from 13,000 km the camera gets to 39 degrees north or south, from 2,000 km to 70, and close by to 84. It also cannot become smaller than about half the usual size.
- The line at the bottom and the "Map data" sheet name the sources (`apps/web/src/credits.ts`). Add new ones there: Cesium's own line is not shown.

## Phase 3: whole planet, every team

Done: real Minecraft textures at every zoom level, the planet's ground, team areas, a production web server.

- Blocks use the textures of the official client. Coarse levels keep them too, instead of flat colours. All levels together: 7.3 MB/km2 on the test world.
- Everywhere without chunks, the ground is made of Minecraft blocks chosen from ESA WorldCover land cover, elevation and climate: real cubes with steps, trees and water within 12 km of the camera, a picture on the globe beyond that.
- Below-sea-level land is land again. Converted chunks replace the ground, and their colours are used when zoomed out.
- 255 areas of 39 teams from OpenStreetMap borders. Two overlapping worlds give exactly the tiles of two worlds cut along the border, also after the border or a world moves (`PipelineTest`).
- A change showed in an open browser after 14.7 s with all of this running.

Not done:

- The unbuilt ground has no houses, and roads only as a layer: towns are grass with patches of stone.
- Overlap was tested with two generated worlds, not two real ones.
- Worlds shifted by part of a chunk are split at the nearest chunk, which can leave a gap or overlap narrower than a chunk at the border.

Staff decisions needed (`tools/setup/area-overrides.json`). Until then the first name wins:

- Afghanistan, Iran, Pakistan: Middle East or TeamCIS
- Cyprus: Balkans or Türkiye
- British Indian Ocean Territory: UK or South Asia
- Crimea is inside both the Ukrainian and Russian borders in OpenStreetMap; the smaller area, Ukraine, wins.
- Theme Parks and Military Builders are worldwide and own no land, so they only show where no other team has chunks, unless areas are drawn for them.

## Random build

A button under the search box flies to a random build (`apps/web/src/explore.ts`). `/api/showcase` picks up to 500 named claims from the BTE API that lie on converted land, finished ones first and spread over cities (`apps/api/src/showcase.ts`). Without any, there is no button.

## Container images

`.github/workflows/images.yml` builds `web`, `ingest` and `worker` from one `Dockerfile` and pushes them to ghcr.io, all three with the same version number. `.dockerignore` lists what may get in, so `data/` with Mojang's files never can. Tested from images: setup, upload of the test world, conversion, and the map in a browser. The monitor is in the `ingest` image but not in `compose.yaml`, because it belongs on another machine.

## Known limits

- `/bteearth hide` applies per server, so someone who plays on several has to use it on each.
- Open maps redraw the planet's ground at most every 5 minutes after a change; the builds themselves update within 15 s.

## Next

Try the plugin on one real team server.
