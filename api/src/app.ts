import fs from 'node:fs';
import path from 'node:path';
import type {IncomingMessage, ServerResponse} from 'node:http';
import {gzipSync} from 'node:zlib';
import {LandCover, MAX_LEVEL} from './landcover.ts';

const TYPES: Record<string, string> = {'.html': 'text/html', '.json': 'application/json', '.geojson': 'application/json', '.png': 'image/png', '.glb': 'model/gltf-binary', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.xml': 'text/xml', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml'};
const FOREVER = 'public, max-age=31536000, immutable', DAY = 'public, max-age=86400';

function sendFile(res: ServerResponse, base: string, url: string, headers: Record<string, string> = {}) {
  let name: string;
  try {
    name = decodeURIComponent(url.split('?')[0]);
  } catch {
    return fail(res, 400);
  }
  if (name.includes('\0')) return fail(res, 400);
  const file = path.normalize(path.join(base, name));
  if (!file.startsWith(base + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return fail(res, 404);
  res.writeHead(200, {'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', ...headers});
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

function fail(res: ServerResponse, status: number, text = '') {
  res.writeHead(status);
  res.end(text);
}

/** Never leaves a half-written file under its final name. */
function save(file: string, data: Uint8Array) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const temporary = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(temporary, data);
  fs.renameSync(temporary, file);
}

interface Feature {
  type: 'Feature';
  properties: Record<string, unknown>;
  geometry: {coordinates: unknown};
}
interface Indexed {feature: Feature; box: [number, number, number, number]}

function boxOf(feature: Feature): Indexed['box'] {
  const box: Indexed['box'] = [Infinity, Infinity, -Infinity, -Infinity];
  const visit = (c: any) => {
    if (Array.isArray(c[0])) return c.forEach(visit);
    box[0] = Math.min(box[0], c[0]);
    box[1] = Math.min(box[1], c[1]);
    box[2] = Math.max(box[2], c[0]);
    box[3] = Math.max(box[3], c[1]);
  };
  visit(feature.geometry.coordinates);
  return box;
}

export interface Folders {
  /** Converted worlds, written by the worker. */
  tiles: string;
  /** Downloaded data that can be fetched again. */
  cache: string;
  /** Road files; optional. */
  roads?: string;
  /** Address of the upload service's player list, such as http://127.0.0.1:8080/v1/players; optional. */
  players?: string;
}

/** Everything the map page asks for, apart from the page itself. Calls next() for other addresses. */
export function createApp(folders: Folders) {
  const cover = new LandCover(folders.cache);
  const running = new Map<string, Promise<unknown>>();
  const collections = new Map<string, {time: number; features: Indexed[]}>();

  /** Makes a file once, even if many visitors ask for it at the same time. A failed refresh keeps the old copy. */
  async function cached(name: string, maxAgeHours: number, make: () => Promise<Uint8Array>): Promise<string> {
    const file = path.join(folders.cache, name), exists = fs.existsSync(file);
    if (exists && Date.now() - fs.statSync(file).mtimeMs < maxAgeHours * 3.6e6) return name;
    let job = running.get(name);
    if (!job) {
      job = make().then(data => save(file, data)).finally(() => running.delete(name));
      running.set(name, job);
    }
    await job.catch(error => {
      if (!exists) throw error;
      console.error(`Keeping the old ${name}:`, error);
    });
    return name;
  }

  async function download(url: string): Promise<Uint8Array> {
    const r = await fetch(url, {signal: AbortSignal.timeout(30_000)});
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  }

  let players = {time: 0, text: '{"players":[]}', skins: new Set<string>()};
  let asking: Promise<void> | undefined;

  /** The players online now. However many visitors ask, the upload service is asked at most once per second. */
  async function online() {
    if (folders.players && Date.now() - players.time > 1000) {
      asking ??= download(folders.players).then(data => {
        const text = Buffer.from(data).toString();
        players = {time: Date.now(), text, skins: new Set(JSON.parse(text).players.map((p: {skin: string}) => p.skin))};
      }).finally(() => asking = undefined);
      await asking;
    }
    return players;
  }

  async function downloadSkin(hash: string): Promise<Uint8Array> {
    const data = await download(`https://textures.minecraft.net/texture/${hash}`);
    if (data.length > 200_000 || Buffer.from(data.subarray(1, 4)).toString() !== 'PNG') throw new Error(`Skin ${hash} is not a small PNG`);
    return data;
  }

  function readFeatures(file: string): Indexed[] {
    const time = fs.statSync(file).mtimeMs;
    let entry = collections.get(file);
    if (entry?.time !== time) {
      entry = {time, features: JSON.parse(fs.readFileSync(file, 'utf8')).features.map((feature: Feature) => ({feature, box: boxOf(feature)}))};
      collections.set(file, entry);
    }
    return entry!.features;
  }

  /** Sends the features that overlap ?bbox=west,south,east,north as GeoJSON. */
  function sendFeatures(res: ServerResponse, url: URL, files: string[], filter: (f: Feature) => boolean = () => true) {
    const [w, s, e, n] = (url.searchParams.get('bbox') ?? '').split(',').map(Number);
    if (![w, s, e, n].every(Number.isFinite)) return fail(res, 400, 'bbox required');
    const features = files.flatMap(readFeatures).filter(({feature, box}) => box[2] >= w && box[0] <= e && box[3] >= s && box[1] <= n && filter(feature)).map(i => i.feature);
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({type: 'FeatureCollection', features}));
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    // a path such as //host would otherwise be read as another server's address
    const url = new URL(`http://x${req.url!.startsWith('/') ? req.url : '/'}`), p = url.pathname;
    if (p.startsWith('/tiles/')) {
      // everything except the manifest has its content hash in the name
      sendFile(res, folders.tiles, p.slice(6), {'Cache-Control': p === '/tiles/manifest.json' ? 'no-cache' : FOREVER, ...p.endsWith('.glb') && {'Content-Encoding': 'gzip'}});
      return true;
    }
    const tile = /^\/(elevation|ground)\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})$/.exec(p);
    if (tile) {
      const [z, x, y] = tile.slice(2).map(Number), ground = tile[1] === 'ground';
      if (z > (ground ? MAX_LEVEL : 15) || x >= 2 ** z || y >= 2 ** z) return fail(res, 404), true;
      if (ground) {
        const name = await cached(`ground/${z}/${x}_${y}.gz`, 1e6, async () => gzipSync(await cover.tile(z, x, y)));
        sendFile(res, folders.cache, `/${name}`, {'Content-Encoding': 'gzip', 'Cache-Control': DAY});
      } else {
        const name = await cached(`elevation/${z}_${x}_${y}.png`, 1e6, () => download(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`));
        sendFile(res, folders.cache, `/${name}`, {'Cache-Control': DAY});
      }
      return true;
    }
    if (p === '/api/claims') {
      const name = await cached('claims.geojson', 1, () => download('https://api.buildtheearth.net/api/v1/claims/geojson'));
      sendFeatures(res, url, [path.join(folders.cache, name)]);
      return true;
    }
    if (p === '/api/players') {
      const {text} = await online();
      res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=1'});
      res.end(text);
      return true;
    }
    const skin = /^\/api\/skin\/([0-9a-f]{1,64})$/.exec(p)?.[1];
    if (skin) {
      // only skins in use, so that nobody can fill the disk with others
      if (!(await online()).skins.has(skin)) return fail(res, 404), true;
      sendFile(res, folders.cache, `/${await cached(`skins/${skin}.png`, 1e6, () => downloadSkin(skin))}`, {'Cache-Control': DAY});
      return true;
    }
    if (p === '/api/roads') {
      const files = folders.roads && fs.existsSync(folders.roads) ? fs.readdirSync(folders.roads).filter(f => f.endsWith('.geojson')).map(f => path.join(folders.roads!, f)) : [];
      sendFeatures(res, url, files, f => f.properties.layer === 'roads' && !f.properties.is_tunnel);
      return true;
    }
    return false;
  }

  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    handle(req, res).then(done => done || next(), error => {
      console.error(req.url, error);
      if (res.headersSent) res.destroy();
      else fail(res, 502);
    });
  };
}

export {fail, sendFile};
