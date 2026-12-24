// The public web server: the map page, the converted worlds and the data for the layers.
import cluster from 'node:cluster';
import http from 'node:http';
import path from 'node:path';
import {createApp, DAY, fail, FOREVER, sendFile} from './app.ts';

const {TILES_DIR, CACHE_DIR, WEB_DIR, ROADS_DIR, PLAYERS_URL, AREAS_FILE, PORT = '8080', HOST = '127.0.0.1', PROCESSES = '2', CACHE_GB = '50'} = process.env;
if (!TILES_DIR || !CACHE_DIR || !WEB_DIR) {
  console.error('Set TILES_DIR, CACHE_DIR and WEB_DIR (web/dist after "npm run build"). Optional: ROADS_DIR, PLAYERS_URL, AREAS_FILE, PORT, HOST, PROCESSES, CACHE_GB.');
  process.exit(2);
}

if (cluster.isPrimary) {
  // This process only takes in connections and passes them on. A busy Node process does that too slowly:
  // when many people arrive at once, they would wait for seconds before their first answer.
  const count = Math.max(1, Math.floor(Number(PROCESSES)) || 1);
  let stopping = false;
  for (let i = 0; i < count; i++) cluster.fork();
  cluster.on('exit', (worker, code, signal) => {
    if (stopping) return;
    console.error(`A web process stopped (${signal ?? code}), starting another`);
    setTimeout(() => stopping || cluster.fork(), 1000);
  });
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => {
    stopping = true;
    for (const worker of Object.values(cluster.workers ?? {})) worker?.process.kill();
    process.exit(0);
  });
  let ready = 0;
  cluster.on('listening', () => {
    if (++ready === count) console.log(`Listening on http://${HOST}:${PORT} with ${count} processes`);
  });
} else serve();

function serve() {
  const app = createApp({tiles: path.resolve(TILES_DIR!), cache: path.resolve(CACHE_DIR!), cacheLimit: Number(CACHE_GB) * 1e9 || undefined, roads: ROADS_DIR && path.resolve(ROADS_DIR), players: PLAYERS_URL, areas: AREAS_FILE && path.resolve(AREAS_FILE)});
  const web = path.resolve(WEB_DIR!);
  const server = http.createServer({keepAliveTimeout: 65_000}, (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405);
    app(req, res, () => {
      const p = req.url!.split('?')[0];
      // everything in assets has its content hash in the name
      sendFile(req, res, web, p === '/' ? '/index.html' : p, {'Cache-Control': p.startsWith('/assets/') ? FOREVER : p.startsWith('/cesium/') ? DAY : 'no-cache'}).catch(error => {
        console.error(req.url, error);
        if (res.headersSent) res.destroy();
        else fail(res, 502);
      });
    });
  });
  // many people can arrive in the same second, for example after an announcement: let their connections wait instead of refusing them
  server.listen({port: Number(PORT), host: HOST, backlog: 4096});
}
