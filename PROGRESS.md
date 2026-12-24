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
- The plugin has only run against a mock server. It has never been loaded by a real Paper server, because that needs someone to accept Minecraft's EULA. The effect on tick time is therefore not measured.
- World folder detection for Minecraft 26.1 and newer is written from the known layout, not tried.
- Chunks from before Minecraft 1.18 are passed on with less stripping; this path has no test.

Choice: browsers check the small manifest every 15 s instead of holding a connection open. It works through any CDN and needs no extra service.

## Known limits

- The green globe around the builds is a placeholder coloured by elevation. Land below sea level shows as water.
- Detail stops at 8-block cells; zoomed far out the area should fade into the planet's base layer.
- The players layer is not built yet; the plugin does not send players.
- Worlds that overlap are both shown until team areas exist.
- Every browser downloads the whole manifest; with many thousands of cells it needs splitting.
- Roads come from the downloaded test data and only exist in the test areas.
- `web` has no production backend: claims, roads, elevation and tiles are served by the Vite dev server.

## Next

Try the plugin on a real test server. Then phase 3: the planet's base layer and team areas.
