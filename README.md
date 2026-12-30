<!-- markdownlint-disable -->
<div align="center">

<img width="128" src="https://github.com/BuildTheEarth/assets/blob/main/logos/logo_archive_2.png?raw=true" alt="BuildTheEarth logo" />

# BTE Earth

_Everything BuildTheEarth teams have built in Minecraft, in 3D and at its real place on the globe._

[![CI](https://github.com/BuildTheEarth/bte-earth/actions/workflows/ci.yml/badge.svg)](https://github.com/BuildTheEarth/bte-earth/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![chat](https://img.shields.io/discord/690908396404080650.svg?color=768AD4&label=discord&logo=discord&logoColor=white)](https://discord.gg/ck8ykqgyu5)

**[Open the map](https://bte-earth.kyanvde.be)**

</div>
<!-- markdownlint-restore -->

![The centre of Sankt Vith in Belgium on the map, with claims, streets and a warp](docs/images/city.jpg)

- **Every block in 3D**, from space down to street level, with Minecraft's own textures.
- **Always up to date.** A plugin sends what teams build, and it's on the map within minutes.
- **Layers** for claims, roads, places and borders, warps, and the players who are online.
- **Search** for towns, streets, claims, players and `/tpll` coordinates.
- **Works on phones.**

## For build teams

Want your builds on the map? Ask the BTE staff for a token and follow the [plugin guide](docs/plugin.md). It takes a few minutes.

## For developers

You need [Java 25](https://adoptium.net) and [Node](https://nodejs.org) 22.18 or newer. This builds everything and starts the map with a small generated city. It downloads the official Minecraft client for its textures, so read the [EULA](https://www.minecraft.net/eula) first.

```bash
git clone https://github.com/BuildTheEarth/bte-earth.git
```

```bash
cd bte-earth && npm run try -- --accept-eula
```

| Folder                             | Description                                       | Stack                      |
| ---------------------------------- | ------------------------------------------------- | -------------------------- |
| [`apps/frontend`](apps/frontend)   | The map                                           | TypeScript, CesiumJS, Vite |
| [`apps/api`](apps/api)             | Web server for the page, the tiles and the layers | TypeScript, Node           |
| [`apps/plugin`](apps/plugin)       | Plugin for the teams' Minecraft servers           | Java, Paper                |
| [`apps/receiver`](apps/receiver)   | Receives chunks from the plugins                  | Java, PostgreSQL           |
| [`apps/converter`](apps/converter) | Converts chunks into 3D tiles                     | Java, BlueMap              |
| [`packages`](packages)             | Code shared by the Java apps                      | Java                       |
| [`tools`](tools)                   | Set-up, development and checks                    | JavaScript, Java           |
| [`deploy`](deploy)                 | Files to run it on a server                       | Docker, nginx              |

## Documentation

|                                        |                                               |
| -------------------------------------- | --------------------------------------------- |
| [Plugin guide](docs/plugin.md)         | Put your team's builds on the map             |
| [Architecture](docs/architecture.md)   | How it works, and why                         |
| [Development](docs/development.md)     | Run, change and check the code                |
| [Self-hosting](docs/self-hosting.md)   | Run your own map                              |
| [Configuration](docs/configuration.md) | All settings                                  |
| [Contributing](CONTRIBUTING.md)        | Branches, commits, pull requests and releases |

## License

[MIT](LICENSE). The libraries and data we use are in [THIRD_PARTY.md](THIRD_PARTY.md). BTE Earth is not an official Minecraft product, and is not approved by or associated with Mojang or Microsoft.
