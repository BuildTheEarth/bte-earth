# Architecture

How a block that somebody places ends up on the globe, and why it works this way. To run the code, see [development](development.md).

```mermaid
flowchart LR
    subgraph team [Minecraft server of a team]
        world[(Region files)] --> plugin
    end
    plugin -- "chunks, players, warps" --> receiver
    receiver --> archive[(Archive)]
    receiver --> db[(PostgreSQL)]
    db -- "changed tiles" --> converter
    archive --> converter
    converter --> tiles[(Tiles)]
    tiles --> api
    receiver -- "players, warps" --> api
    data([OpenStreetMap, elevation,<br>land cover, BTE API]) --> api
    api --> web[Map in the browser]
```

| Part                                            | Task                                                                                                                  |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| [`apps/plugin`](../apps/plugin)                 | Finds saved chunks that changed, strips them and uploads them. Reports players and warps.                             |
| [`apps/receiver`](../apps/receiver)             | Receives all that, keeps the chunks as normal Minecraft worlds and queues the tiles they belong to. Also the monitor. |
| [`apps/converter`](../apps/converter)           | Converts queued tiles into 3D tiles with six levels of detail.                                                        |
| [`apps/api`](../apps/api)                       | Serves the page, the tiles, the ground between the builds, search and the layers.                                     |
| [`apps/frontend`](../apps/frontend)             | The map. CesiumJS draws the globe, our own renderer the blocks.                                                       |
| [`packages/projection`](../packages/projection) | BTE coordinates to real ones and back. From Terra++.                                                                  |
| [`packages/sync`](../packages/sync)             | Reading, stripping and sending of chunks. No dependencies, because it runs inside Minecraft servers.                  |
| [`packages/store`](../packages/store)           | Database, queue and archive.                                                                                          |

## Words we use

| Word                 | Meaning                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Block grid**       | The BTE projection's coordinates, on which one block is about one metre. The offsets in a plugin's config move a world onto it. |
| **Tile**             | At level 0, a square of 128 × 128 blocks. Each level up covers twice the size with blocks twice as coarse, up to level 5.       |
| **Cell**             | 4096 × 4096 blocks: the largest tile and everything below it. Listed in one file.                                               |
| **Group**            | 32 × 32 cells, listed in one file.                                                                                              |
| **Manifest**         | The list of all groups. The only file whose content changes under the same name.                                                |
| **Claim**            | An area that somebody builds, from the BTE API.                                                                                 |
| **Area**             | The land of a build team. Decides who is shown where worlds overlap.                                                            |
| **Generated ground** | What the map draws where nobody has sent chunks.                                                                                |

## From server to tiles

**The plugin reads files, not the running world.** That costs the server hardly any tick time, and needs no cooperation from other plugins. A change is therefore seen once Minecraft saves the chunk, about every 5 minutes.

**It strips chunks before sending.** Contents of containers, text on signs, command blocks and entities never leave the server. Of a player head, only the name of its picture is sent.

**Chunks are archived as normal worlds**, so everything can be converted again without asking the teams. That happens by itself when `RENDERER_VERSION` in `LiveConverter` goes up.

**The database is the queue.** Several converters can share it. New edits go first, and a tile that fails is tried again later, up to 8 times, without holding up others.

**Overlaps are decided per chunk.** The team that owns the land is shown; if it has no chunk there, the next one is. A city beats its state, and a state its country.

**BlueMap draws each kind of block once.** The converter reuses that result, merges neighbouring faces of the same block and leaves out what cannot be seen. That makes tiles small: about 7 MB/km² for the test city, with all levels.

## Tiles

`TileWriter` describes the format, and `apps/frontend/src/world/mesh.ts` reads it.

- Tiles hold shapes and numbers of textures. The textures themselves are one shared picture.
- Names contain a hash of the content, so browsers and CDNs can keep them forever. Replaced files stay for a day, because open maps may still ask for them.
- Coarse levels have the average colours of what they cover, and squares that are at least a quarter water look like water.
- From further than 12 km, builds are pictures on the globe: of cells, of groups, and of the whole planet.

Open maps ask for the manifest every 15 seconds and load only what changed. That works through any CDN and needs no open connections.

## The ground between the builds

The browser makes it, in background threads (`apps/frontend/src/ground`), from one small file per square with heights and land cover. There are two looks: a quiet paper map, which is the default, and Minecraft terrain.

It fills everything that the worlds leave open, also inside a tile: the pictures of cells tell where chunks are.

## Drawing

- `world/world.ts` chooses what to draw, asks for it and changes between levels. `world/blocks.ts` and `world/shaders.ts` draw it.
- Every place goes straight to the detail it needs, nearest first. Until that has arrived, the best known version is shown.
- Finer blocks first take the shape of the coarser ones they replace, and then grow into their own.
- `globe/soft.ts` fades pictures on the globe and uses private parts of Cesium. **Check it after every update of Cesium.**
- Background threads sort the faces of a tile into chunks of 32 blocks and by direction (`world/chunks.ts`). Each frame draws only what faces the camera, is in view and is not hidden behind something else. The depth of the picture before tells what is hidden (`world/culling.ts`), which uses private parts of Cesium too.
- `pace.ts` draws the map only while something changes, and then no more often than takes half of the graphics card's time, but at least 60 times per second. While nothing happens it draws once per second. **Something new that moves by itself has to be part of `busy` in `main.ts`.**
- `quality.ts` lowers sharpness and then detail when the map runs below 40 fps or takes the graphics card more than 20 ms, and brings them back when there is room.

## Measured

On a machine with 4 cores and no graphics card, with generated worlds:

| What                                                        | Result                                                                      |
| ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| Converting                                                  | about 15 tiles per second, or 4.5 core-hours per 1,000 km²                  |
| An edit, once Minecraft saved it                            | on an open map after about 15 s, plus up to a minute until the plugin looks |
| Tick times of a Paper server while uploading without limits | median the same, slowest 1% at most 3 ms longer                             |
| 1,000 visitors arriving at once, with nginx                 | page complete after 5.7 s                                                   |
| A visitor who keeps moving                                  | 2 to 3 Mbit/s, so 1 Gbit/s serves about 400 without a CDN                   |

A real world of 115 GB gave 13 GB of tiles.

## Known limits

- The generated ground has no houses. Roads are a layer on top.
- `/bteearth hide` applies to one server.
- Piglin and dragon heads have a simple look.
- Minecraft versions before 1.13 are not supported.
- The colours of builds seen from space are up to 10 minutes old.
- Not tested yet: Folia, Safari, screen readers, and Bedrock players through Geyser.
