---
name: add-layer
description: Add a layer or a new source of data to the BTE Earth map, such as events or a second warp plugin. Use when something new should be shown on the globe.
---

# Add a layer

1. **Look at the closest one** in `apps/frontend/src/layers`: `warps.ts` for places with a name, `borders.ts` for lines, `players.ts` for things that move, `layers.ts` for shapes from GeoJSON.
2. **Implement `Layer`** from `layers/layers.ts` and add it to the list in `main.ts`. The switch in the layers sheet and the part in links follow from that. Decide what old links that don't know the layer should do.
3. **Serve the data from `apps/api`**, never straight from somebody else's server: add the address to `app.ts`, keep a copy with `FileCache` and send a fitting `Cache-Control`.
4. **Names and signs go through `MapNames`**, so that they make room for each other.
5. **Draw an icon** of your own in `ui/icons.ts`. Not one of Mojang's.
6. **Name the source** in `ui/credits.ts` and `THIRD_PARTY.md`.
7. **Add a check** in `tools/checks` with made-up data, and look at the result with the `check-map` skill.

For warps of another plugin, only implement `WarpSource` in `apps/plugin` and add it to `WarpReporter.find`.
