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

## Known limits

- The green globe around the builds is a placeholder coloured by elevation. Land below sea level shows as water.
- Detail stops at 8-block cells; zoomed far out the area should fade into the planet's base layer.
- The players layer needs the plugin.
- Roads come from the downloaded test data and only exist in the test areas.
- `web` has no production backend: claims, roads, elevation and tiles are served by the Vite dev server.

## Next

Phase 2: Paper plugin that uploads changed chunks, ingest service, re-converting only what changed.
