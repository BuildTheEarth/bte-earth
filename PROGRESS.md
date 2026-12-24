# Progress

Plan: https://claude.ai/artifact/AHsh9pLixRiHuTUwLR3X6y

## Phase 1: one area on the globe

Done: projection, test world, converter, globe, claims and roads layers, tile and position checks.

Measured on the generated test world (4 threads, one 512 x 512 block region each):

| Area | MB/km2, all levels | Core-seconds/km2 |
| --- | --- | --- |
| City | 23.3 | 72 |
| Suburb | 11.9 | 68 |
| Forest | 18.9 | 89 |
| Flat | 3.9 | 47 |

These include start-up. Converting all seven regions in one run took 33 core-seconds/km2.
Real builds have interiors and more detailed blocks, so expect larger numbers.

Not done:
- 30 fps on a mid-range laptop is not measured; the development machine has no graphics card. A street view draws about 1.9 million triangles.
- No real team world or height datapack has been tried.
- Live refresh swaps only the changed cell (`tools/check-refresh.mjs`, needs the dev server); not tried with a really re-converted world.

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
| --- | --- | --- | --- |
| 1.21.8 | 1.3 / 1.3 ms | 1.9 / 2.0 ms | 2.3 / 4.1 ms |
| 26.3 | 1.2 / 1.2 ms | 1.8 / 1.9 ms | 2.6 / 5.6 ms |

- Text in chests, signs, command blocks and entity names was in the server's files and not in the archive.
- Edits made while the map was down arrive once it is back. An edit saved just before a killed server arrives after its restart.
- With the default settings and only Paper's own autosave, one edit took 182 s to reach the archive. Paper saves chunks about every 5 minutes, so expect up to roughly 6 minutes.
- `/bteearth` and the log now say when chunks cannot be read. Before, they were skipped silently.
- Chunks that have no place on Earth, such as a lobby at block 0, 0, are left out instead of failing.

Not tried: real players online, other plugins such as WorldEdit or Multiverse, a height datapack, Folia, worlds of realistic size.

## Interface

- White sheets are for reading (search, place card); the dark view buttons act on the map. The first one opens a sheet with a switch per layer. The lower edge of the search box shows loading. Icons are our own pixel drawings in `web/src/icons.ts`, not Mojang's.
- On phones the place card is a sheet that can be swiped down, and the map moves so the place stays visible above it.
- Phones load coarser builds, keep less in memory and skip edge smoothing. On any device, detail drops while the map runs below 24 fps and comes back above 45 fps.
- Tested with emulated phones only (390 and 320 pixels wide, and on its side). Not tried: real phones, Safari, battery use, screen readers.

## Monitoring

- `ingest monitor` checks every service once a minute, tells Discord about problems and serves a status page. README lists what it reports.
- The plugin (0.4.0) reports its version, first sync, unreadable chunks and its last problem every minute. The worker leaves a heartbeat in the database.
- Tested by breaking each part on purpose, with a stand-in for Discord. Not tried: a real Discord channel, or weeks of running.

## Search and place links

- Search covers 162,648 towns in many languages and about 28,000 claims. Each search took 6 to 74 ms on this machine.
- Clicking the map gives the `/tpll` command, the team that owns the land, its server address and version, and a link to share.
- The BTE API's 553 showcases have no coordinates, so notable builds cannot be searched yet. Claims with photos come first instead.
- There is no street address search.
- The address belongs to the team that owns the land. Where another team's chunks fill a gap, it is not the server the chunks came from.

## Players layer

Faces and names of everyone online, toggleable, seen through buildings but not through the planet. Clicking one flies there.

Tested with a real game client on Paper 1.21.8 (plugin 0.3.0): a move shows on the server's list after 12 s, hiding and spectating take 3 s, and hidden players stay hidden. Browsers ask every 3 s on top. Automated tests cover vanished, invisible and lobby players, world offsets, bad lists and wrong tokens; `tools/check-players.mjs` covers the page.

Not tried: Folia, Minecraft 26.3 with a player online, real vanish plugins, Bedrock players through Geyser, many players at once.

## Phase 3: whole planet, every team

Done: real Minecraft textures at every zoom level, the planet's ground, team areas, a production web server.

- Blocks use the textures of the official client. Coarse levels keep them too, instead of flat colours. All levels together: 15.2 MB/km2 on the test world.
- Everywhere without chunks, the globe is drawn as Minecraft blocks chosen from ESA WorldCover land cover, elevation and climate. Single blocks with their textures appear below about 0.75 m per pixel, on the same grid as the builds.
- Below-sea-level land is land again. Converted chunks replace the ground, and their colours are used when zoomed out.
- 255 areas of 39 teams from OpenStreetMap borders. Two overlapping worlds give exactly the tiles of two worlds cut along the border, also after the border or a world moves (`PipelineTest`).
- A change showed in an open browser after 14.7 s with all of this running.

Not done:
- The unbuilt ground is flat texture on smooth terrain, with shading at height steps. It has no real cube steps, trees or houses.
- Overlap was tested with two generated worlds, not two real ones.
- Worlds shifted by part of a chunk are split at the nearest chunk, which can leave a gap or overlap narrower than a chunk at the border.

Staff decisions needed (`tools/area-overrides.json`). Until then the first name wins:
- Afghanistan, Iran, Pakistan: Middle East or TeamCIS
- Cyprus: Balkans or Türkiye
- British Indian Ocean Territory: UK or South Asia
- Crimea is inside both the Ukrainian and Russian borders in OpenStreetMap; the smaller area, Ukraine, wins.
- Theme Parks and Military Builders are worldwide and own no land, so they only show where no other team has chunks, unless areas are drawn for them.

## Known limits

- `/bteearth hide` applies per server, so someone who plays on several has to use it on each.
- Every browser downloads the whole manifest and the index of every cell; with many thousands of cells both need splitting.
- Roads come from the downloaded test data and only exist in the test areas.
- Open maps redraw the planet's ground at most every 5 minutes after a change; the builds themselves update within 15 s.

## Next

Try the plugin on one real team server, then split the manifest.
