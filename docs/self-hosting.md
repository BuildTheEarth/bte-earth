# Self-hosting

How to run your own map with Docker. You need a server with 10 GB of memory and disk space for the worlds: a 115 GB world gave 13 GB of tiles. For all settings, see [configuration](configuration.md).

## Install

1. Put [compose.yaml](../deploy/compose.yaml) in a folder, with a copy of [.env.example](../deploy/.env.example) as `.env` next to it, and fill that in.
2. Prepare the data once. This takes about 10 minutes and downloads the official Minecraft client for its textures, so read the [EULA](https://www.minecraft.net/eula) first.

   ```bash
   docker compose run --rm setup
   ```

3. Start everything:

   ```bash
   docker compose up -d
   ```

4. Load the areas of the build teams:

   ```bash
   docker compose exec receiver receiver/bin/receiver set-areas data/areas.geojson
   ```

The map is on `127.0.0.1:8080` and the upload service on `127.0.0.1:8090`.

5. Put a proxy with HTTPS in front of both. For the upload service, let `/v1/*` through and allow uploads of 64 MB. [nginx.conf](../deploy/nginx.conf) is an example for the map that also sends the tiles straight from disk.

For large worlds, bind the `data` volume to a folder on a big disk that user 1000 may write to.

## Team servers

Each Minecraft server gets its own token, which is shown once. Running it again makes a new one, and the old one stops working.

```bash
docker compose exec receiver receiver/bin/receiver add-server NAME
```

Link it to its team, so that its builds are shown on its own land where worlds overlap. `TEAM_ID` is the `id` in the [BTE API](https://api.buildtheearth.net/api/v1/buildteams).

```bash
docker compose exec receiver receiver/bin/receiver set-team NAME TEAM_ID
```

Then send the team the token, the address of the upload service and the [plugin guide](plugin.md).

| Other commands       |                           |
| -------------------- | ------------------------- |
| `revoke-server NAME` | Blocks a server           |
| `convert-again`      | Converts everything again |
| `set-areas FILE`     | Replaces all team areas   |

## Update

Look at [upgrading](upgrading.md) first. Then set the new versions in `.env` and run:

```bash
docker compose pull
```

```bash
docker compose up -d
```

Every service has its own version, listed under [releases](../../../releases). `0.4` follows all fixes to version 0.4, which never need work by hand. A new middle number can.

Update the receiver before the plugins.

## Backups

Only the database and `archive` in the data folder can't be made again. `tiles`, `work` and `cache` can, although converting everything takes time.

## Team areas

`setup` makes `areas.geojson` from the countries in the BTE API, with borders from OpenStreetMap. Where areas overlap the smallest wins. Exceptions are in [area-overrides.json](../tools/setup/area-overrides.json), including areas drawn by hand. To make the file again:

```bash
docker compose run --rm --entrypoint node frontend tools/setup/build-areas.mjs
```

Load it with `set-areas` as above. Only what changed is converted again.

Two teams claim some countries. Until staff decide, the first one is used: the Middle East or TeamCIS for Afghanistan, Iran and Pakistan, the Balkans or Türkiye for Cyprus, and the UK or South Asia for the British Indian Ocean Territory.

## Before many visitors come

Make the ground around all builds and claims ahead of time. Otherwise the first visitor to a region waits for downloads. This can be stopped and started again.

```bash
docker compose exec frontend node apps/api/src/prepare.ts
```

A CDN in front saves most of the traffic. Tell it to follow the `Cache-Control` headers and to cache `/tiles/`, `/land/` and `/api/`, as some only cache known file types.

## Monitoring

The monitor checks everything once a minute, tells a Discord channel what broke and what works again, and has a status page for staff. It reports services that don't answer, a converter that is stuck, tiles that failed, silent team servers and full disks.

It's part of the `receiver` image and needs the database. Run it on another machine if you can, or it goes down together with the rest:

```bash
docker run -d --name bte-earth-monitor --restart unless-stopped --env-file monitor.env ghcr.io/buildtheearth/bte-earth/receiver monitor
```

`monitor.env` holds the [settings of the monitor](configuration.md#monitor-receiver-monitor). For graphs, set `METRICS_PORT` and point Prometheus at it.

`/api/health` on the map lists what visitors are missing, such as a search without towns.
