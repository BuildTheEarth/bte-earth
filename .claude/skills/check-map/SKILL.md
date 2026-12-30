---
name: check-map
description: Run the BTE Earth map and check a change in a real browser. Use after changing anything in apps/frontend, apps/api or the tile format, or when asked for a screenshot of the map.
---

# Check the map in a browser

1. **Start the map**, in the background. The first time needs `--accept-eula`, which accepts Minecraft's EULA: ask the user before adding it if `data/minecraft` does not exist yet.

   ```bash
   npm run try
   ```

   It is ready when `http://localhost:5173/` answers, a few seconds after it prints that link. After a change to the page, run it again, or use `npm run dev` instead.

2. **Run the checks** that belong to the change, one or two at a time. They draw without a graphics card, so more at once run out of time.

   | Changed                   | Run                                                        |
   | ------------------------- | ---------------------------------------------------------- |
   | Controls, layers, phones  | `node tools/checks/check-ui.mjs mouse` and `fingers`       |
   | Ground between the builds | `check-ui.mjs generated`, `gaps`, `ground`                 |
   | Drawing of builds, detail | `check-ui.mjs even`, `loading`                             |
   | Roads, names, borders     | `check-ui.mjs roads`, `towns`                              |
   | The view from space       | `check-ui.mjs planet`                                      |
   | Search, players, warps    | `check-search.mjs`, `check-players.mjs`, `check-warps.mjs` |
   | Tile format               | `check-tiles.mjs`, `check-position.mjs`                    |

3. **Look at it.** Take a picture and open it; passing checks don't say that it looks good.

   ```bash
   node tools/dev/screenshot.mjs data/shot.png "#4.3530,50.8435,330,0,-28" 640 400
   ```

   The numbers are longitude, latitude, height, heading and pitch. The last two are the size; larger ones can take over a minute without a graphics card.

   For pictures that show the project, such as in the README, use the live map at https://bte-earth.kyanvde.be: it has real builds. Leave players out of them.

4. **Stop the map** that you started.

If a check fails, run it alone before you blame the change or the machine, and find out which it is.
