// The public web server: the map page, the converted worlds and the data for the layers.
import http from 'node:http';
import path from 'node:path';
import {createApp, fail, sendFile} from './app.ts';

const {TILES_DIR, CACHE_DIR, WEB_DIR, ROADS_DIR, PLAYERS_URL, AREAS_FILE, PORT = '8080', HOST = '127.0.0.1'} = process.env;
if (!TILES_DIR || !CACHE_DIR || !WEB_DIR) {
  console.error('Set TILES_DIR, CACHE_DIR and WEB_DIR (web/dist after "npm run build"). Optional: ROADS_DIR, PLAYERS_URL, AREAS_FILE, PORT, HOST.');
  process.exit(2);
}
const app = createApp({tiles: path.resolve(TILES_DIR), cache: path.resolve(CACHE_DIR), roads: ROADS_DIR && path.resolve(ROADS_DIR), players: PLAYERS_URL, areas: AREAS_FILE && path.resolve(AREAS_FILE)});
const web = path.resolve(WEB_DIR);
http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405);
  app(req, res, () => {
    const p = req.url!.split('?')[0];
    sendFile(res, web, p === '/' ? '/index.html' : p);
  });
}).listen(Number(PORT), HOST, () => console.log(`Listening on http://${HOST}:${PORT}`));
