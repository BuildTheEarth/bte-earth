# Configuration

All services are set up with environment variables. The images already have the right folders and addresses, so [compose.yaml](../deploy/compose.yaml) only sets the rest. The plugin has its own [config.yml](../apps/plugin/src/main/resources/config.yml).

## Web server (`frontend`)

| Variable         | Default                   | Meaning                                                                                                                                 |
| ---------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `TILES_DIR`      | required                  | Finished tiles, written by the converter                                                                                                |
| `CACHE_DIR`      | required                  | Downloaded data. Must contain what `setup` made.                                                                                        |
| `FRONTEND_DIR`   | required                  | The built page, `apps/frontend/dist`                                                                                                    |
| `AREAS_FILE`     | –                         | Team areas, the same file as given to `receiver set-areas`. Without it, places show no team.                                            |
| `PLAYERS_URL`    | –                         | Address of the upload service's players, such as `http://receiver:8080/v1/players`. The warps are next to it. Without it, both are off. |
| `GEOCODER_URL`   | OpenStreetMap's Nominatim | Search for streets and addresses. Empty turns it off.                                                                                   |
| `GEOCODER_AGENT` | –                         | Who you are, such as `my-map/1.0 (https://example.org)`. Nominatim asks for it, so set it before the map is public.                     |
| `CACHE_GB`       | `50`                      | Above this, the least used data is deleted once a day                                                                                   |
| `PROCESSES`      | `2`                       | Each uses about 650 MB of memory                                                                                                        |
| `HOST`, `PORT`   | `127.0.0.1`, `8080`       |                                                                                                                                         |

## Upload service (`receiver`) and `converter`

| Variable       | Used by   | Default                                           | Meaning                                                         |
| -------------- | --------- | ------------------------------------------------- | --------------------------------------------------------------- |
| `DATABASE_URL` | both      | required                                          | Such as `jdbc:postgresql://127.0.0.1/bte?user=bte&password=...` |
| `ARCHIVE_DIR`  | both      | required                                          | Uploaded chunks                                                 |
| `TILES_DIR`    | converter | required                                          | Finished tiles                                                  |
| `WORK_DIR`     | converter | required                                          | Saves work on later changes                                     |
| `THREADS`      | converter | all cores                                         |                                                                 |
| `HOST`, `PORT` | receiver  | `127.0.0.1`, `8080`                               |                                                                 |
| `JAVA_OPTS`    | both      | `-Xmx6g` for the converter, `-Xmx2g` for receiver | Memory. Give the converter at least 3 GB.                       |

## Monitor (`receiver monitor`)

| Variable                               | Default                 | Meaning                                                                          |
| -------------------------------------- | ----------------------- | -------------------------------------------------------------------------------- |
| `DATABASE_URL`                         | required                |                                                                                  |
| `STATUS_PASSWORD`                      | required                | For the status page, with any user name                                          |
| `RECEIVER_URL`                         | `http://127.0.0.1:8080` |                                                                                  |
| `FRONTEND_URL`                         | –                       | Without it, the website is not checked                                           |
| `DISCORD_WEBHOOK`                      | –                       | Where problems are announced. Keep it secret.                                    |
| `ARCHIVE_DIR`, `TILES_DIR`, `WORK_DIR` | –                       | Folders whose disk space is watched                                              |
| `PING_URL`                             | –                       | Called after every round, for a service that warns when the monitor itself stops |
| `HOST`, `PORT`                         | `127.0.0.1`, `8081`     |                                                                                  |

## Metrics

With `METRICS_PORT` set, each of the three services serves `/metrics` for Prometheus on that port. **Keep the port private**: the numbers include names of servers and worlds.
