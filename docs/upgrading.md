# Upgrading

What needs work by hand, newest first. Everything that is not listed here only needs the steps under [Update](self-hosting.md#update).

## From 0.3 to 0.4.0

The services have new names. Update all three at the same time. Data stays where it is.

|                                         | Before                                                      | Now                                                                         |
| --------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| Images                                  | `ghcr.io/kyanvde/bte-earth/` with `web`, `ingest`, `worker` | `ghcr.io/buildtheearth/bte-earth/` with `frontend`, `receiver`, `converter` |
| Commands                                | `ingest/bin/ingest add-server NAME`                         | `receiver/bin/receiver add-server NAME`                                     |
| Version in `.env`                       | `VERSION`                                                   | `FRONTEND_VERSION`, `RECEIVER_VERSION`, `CONVERTER_VERSION`                 |
| Ports in `.env`                         | `WEB_PORT`, `INGEST_PORT`                                   | `FRONTEND_PORT`, `RECEIVER_PORT`                                            |
| Settings of the monitor                 | `WEB_URL`, `INGEST_URL`                                     | `FRONTEND_URL`, `RECEIVER_URL`                                              |
| Folder of the page, only without Docker | `WEB_DIR`                                                   | `FRONTEND_DIR`                                                              |
| Prometheus                              | `bteearth_ingest_requests_total`                            | `bteearth_receiver_requests_total`                                          |
|                                         | `bteearth_worker_last_seen_timestamp_seconds`               | `bteearth_converter_last_seen_timestamp_seconds`                            |
|                                         | `bteearth_worker_problem`                                   | `bteearth_converter_problem`                                                |

1. Stop everything with `docker compose down`. **Without `-v`**, or the data is deleted.
2. Take over the new [compose.yaml](../deploy/compose.yaml), or change the names in your own. `PLAYERS_URL` contains one too: `http://receiver:8080/v1/players`.
3. If a proxy or the monitor reaches the services by name, change those names as well.
4. Start it with `docker compose up -d`.

Plugins don't have to change anything.
