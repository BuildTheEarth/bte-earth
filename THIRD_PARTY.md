# Third-party code and data

BTE Earth itself is under the [MIT License](LICENSE). It contains or uses the following.

## Code

| What                                                                                   | Where                             | License                                          |
| -------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------ |
| [Terra++](https://github.com/BuildTheEarth/terraplusplus), the BTE projection          | copied into `packages/projection` | [MIT](packages/projection/LICENSE-terraplusplus) |
| [BlueMap](https://github.com/BlueMap-Minecraft/BlueMap), reads worlds and block models | library of `apps/converter`       | MIT                                              |
| [CesiumJS](https://github.com/CesiumGS/cesium), the globe                              | library of `apps/frontend`        | Apache 2.0                                       |
| [flag-icons](https://github.com/lipis/flag-icons)                                      | library of `apps/frontend`        | MIT                                              |
| [Rubik](https://github.com/googlefonts/rubik), the font                                | library of `apps/frontend`        | OFL 1.1                                          |

The other libraries are listed in [package.json](package.json) of each app and in [libs.versions.toml](gradle/libs.versions.toml).

## Data

These sources ask to be named, which the map does under "Map data".

| What                                       | Source                                                                                                                                                             | License                                                                                   |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Borders, roads and names                   | [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, through [OpenMapTiles](https://openmaptiles.org) and [OpenFreeMap](https://openfreemap.org) | ODbL                                                                                      |
| Search for streets and addresses, outlines | OpenStreetMap contributors, through [Nominatim](https://nominatim.org)                                                                                             | ODbL                                                                                      |
| Land cover                                 | © ESA WorldCover project 2021, contains modified Copernicus Sentinel data (2021)                                                                                   | CC BY 4.0                                                                                 |
| Elevation                                  | [Mapzen terrain tiles](https://registry.opendata.aws/terrain-tiles/)                                                                                               | [several, see the list](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) |
| Towns                                      | [GeoNames](https://www.geonames.org)                                                                                                                               | CC BY 4.0                                                                                 |
| Countries of players                       | [Natural Earth](https://www.naturalearthdata.com)                                                                                                                  | public domain                                                                             |

## Minecraft

Block textures and player skins belong to Mojang. They are **not** in this repository or in the images: every installation downloads the official client itself, after accepting the [EULA](https://www.minecraft.net/eula). Never commit them.

BTE Earth is not an official Minecraft product, and is not approved by or associated with Mojang or Microsoft.
