import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type {IncomingMessage, ServerResponse} from 'node:http';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {gunzipSync, gzip} from 'node:zlib';
import {contains, flatten, TeamAreas} from './areas.ts';
import {MAX_BORDER_LEVEL, packBorders} from './borders.ts';
import {packGround} from './ground.ts';
import {LandCover, MAX_LEVEL} from './landcover.ts';
import {indexClaims, loadPlaces, readClaims, search, type Claim, type SearchIndex} from './search.ts';

const TYPES: Record<string, string> = {'.html': 'text/html', '.json': 'application/json', '.geojson': 'application/json', '.png': 'image/png', '.tile': 'application/octet-stream', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.xml': 'text/xml', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml'};
const FOREVER = 'public, max-age=31536000, immutable', DAY = 'public, max-age=86400';

const SMALLER = new Set(['.html', '.json', '.js', '.css', '.svg', '.xml', '.bin', '.wasm']), MAX_PACKED_FILE = 20 << 20, MAX_PACKED = 200 << 20;
const pack = promisify(gzip);

/** Compressed copies of files that are asked for often, the most recently used last. */
const packed = new Map<string, {etag: string; data: Promise<Buffer>; size: number}>();
let packedSize = 0;

function packFile(file: string, etag: string, size: number): Promise<Buffer> {
  let entry = packed.get(file);
  if (entry) packed.delete(file);
  if (entry?.etag !== etag) {
    if (entry) packedSize -= entry.size;
    const made = entry = {etag, size: 0, data: fsp.readFile(file).then(data => pack(data, {level: size > 1 << 20 ? 6 : 9}))};
    made.data.then(data => {
      if (packed.get(file) === made) packedSize += made.size = data.length;
      for (const [name, old] of packed) {
        if (packedSize <= MAX_PACKED) break;
        packed.delete(name);
        packedSize -= old.size;
      }
    }, () => packed.get(file) === made && packed.delete(file));
  }
  packed.set(file, entry);
  return entry.data;
}

const accepts = (req: IncomingMessage) => /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));

/** Answers with a file. Browsers that already have this version only hear that. */
async function sendFile(req: IncomingMessage, res: ServerResponse, base: string, url: string, headers: Record<string, string> = {}) {
  let name: string;
  try {
    name = decodeURIComponent(url.split('?')[0]);
  } catch {
    return fail(res, 400);
  }
  if (name.includes('\0')) return fail(res, 400);
  const file = path.normalize(path.join(base, name));
  if (!file.startsWith(base + path.sep)) return fail(res, 404);
  const handle = await fsp.open(file).catch(error => {
    if (['ENOENT', 'ENOTDIR', 'EISDIR', 'ENAMETOOLONG'].includes(error.code)) return undefined;
    throw error;
  });
  if (!handle) return fail(res, 404);
  try {
    const info = await handle.stat();
    if (!info.isFile()) return fail(res, 404);
    const type = path.extname(file), smaller = !headers['Content-Encoding'] && SMALLER.has(type) && info.size > 1000 && info.size < MAX_PACKED_FILE;
    const etag = `W/"${info.mtimeMs.toString(36)}-${info.size.toString(36)}"`;
    const all: Record<string, string | number> = {'Content-Type': TYPES[type] ?? 'application/octet-stream', ETag: etag, ...smaller && {Vary: 'Accept-Encoding'}, ...headers};
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, all);
      return void res.end();
    }
    if (smaller && accepts(req)) {
      const data = await packFile(file, etag, info.size);
      res.writeHead(200, {...all, 'Content-Encoding': 'gzip', 'Content-Length': data.length});
      return void res.end(data);
    }
    res.writeHead(200, {...all, 'Content-Length': info.size});
    if (req.method === 'HEAD' || !info.size) return void res.end();
    if (info.size < 1 << 20) return void res.end(await handle.readFile()); // much less work than a stream
    // also closes the file when the visitor leaves halfway
    await pipeline(handle.createReadStream({autoClose: false, end: info.size - 1}), res).catch(error => {
      if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error;
    });
  } finally {
    await handle.close();
  }
}

/** Answers with text made for this visitor. */
async function sendJson(req: IncomingMessage, res: ServerResponse, text: string, cache = 'no-cache') {
  const headers = {'Content-Type': 'application/json', 'Cache-Control': cache, Vary: 'Accept-Encoding'};
  if (text.length < 1000 || !accepts(req)) {
    res.writeHead(200, headers);
    return void res.end(text);
  }
  const data = await pack(text, {level: 5});
  res.writeHead(200, {...headers, 'Content-Encoding': 'gzip', 'Content-Length': data.length});
  res.end(data);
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
  geometry: {type: string; coordinates: unknown};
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
  /** Team areas made by tools/build-areas.mjs; optional. */
  areas?: string;
}

/** Everything the map page asks for, apart from the page itself. Calls next() for other addresses. */
export function createApp(folders: Folders) {
  const cover = new LandCover(folders.cache);
  const running = new Map<string, Promise<unknown>>();
  const collections = new Map<string, {time: number; features: Indexed[]}>();

  /** Makes a file once, even if many visitors ask for it at the same time. An old copy is used until its refresh is done. */
  async function cached(name: string, maxAgeHours: number, make: () => Promise<Uint8Array>): Promise<string> {
    const file = path.join(folders.cache, name), exists = fs.existsSync(file);
    if (exists && Date.now() - fs.statSync(file).mtimeMs < maxAgeHours * 3.6e6) return name;
    let job = running.get(name);
    if (!job) {
      job = make().then(data => save(file, data)).finally(() => running.delete(name));
      running.set(name, job);
    }
    if (exists) job.catch(error => console.error(`Keeping the old ${name}:`, error));
    else await job;
    return name;
  }

  async function download(url: string, seconds = 30): Promise<Uint8Array> {
    const r = await fetch(url, {signal: AbortSignal.timeout(seconds * 1000)});
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  }

  /** Heights and land cover of one map tile. */
  function land(z: number, x: number, y: number): Promise<string> {
    return cached(`land/${z}/${x}_${y}.gz`, 1e6, async () => {
      // earlier versions kept both parts apart
      const heights = path.join(folders.cache, `elevation/${z}_${x}_${y}.png`), classes = path.join(folders.cache, `ground/${z}/${x}_${y}.gz`);
      const [a, b] = await Promise.all([
        fs.existsSync(heights) ? fsp.readFile(heights) : download(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`),
        fs.existsSync(classes) ? fsp.readFile(classes).then(data => gunzipSync(data)) : cover.tile(z, x, y),
      ]);
      return packGround(z, a, b);
    });
  }

  /** Administrative borders in one map tile, from the free OpenStreetMap tiles of OpenFreeMap. */
  function borders(z: number, x: number, y: number): Promise<string> {
    return cached(`borders-1/${z}/${x}_${y}.json`, 24 * 60, async () => {
      // the address of the tiles changes with every weekly version
      const source = await cached('openfreemap.json', 24, () => download('https://tiles.openfreemap.org/planet'));
      const {tiles: [address]} = JSON.parse(await fsp.readFile(path.join(folders.cache, source), 'utf8'));
      return packBorders(z, x, y, await download(address.replace('{z}', z).replace('{x}', x).replace('{y}', y)));
    });
  }

  /** Squares that a visitor will ask for when zooming in, the newest last. */
  const ahead: [number, number, number][] = [];
  let preparing = 0;
  /** Visitors who are waiting for a square right now; they come first. */
  let visitors = 0;
  /** Makes four neighbouring squares in quiet moments, because the first time takes up to seconds. */
  function prepare(z: number, x: number, y: number) {
    if (fs.existsSync(path.join(folders.cache, `land/${z}/${x}_${y}.gz`))) return;
    for (let i = 0; i < 4; i++) ahead.push([z, x + (i & 1), y + (i >> 1)]);
    ahead.splice(0, ahead.length - 200);
    for (; preparing < 4 && ahead.length; preparing++) (async () => {
      while (ahead.length) {
        if (visitors) await new Promise(resolve => setTimeout(resolve, 100));
        else await land(...ahead.pop()!).catch(() => {}); // whoever needs it tries again and sees the error
      }
      preparing--;
    })();
  }

  /** Remembers what was made from a file until the file changes. */
  function loaded<T>(make: (file: string) => T): (file: string) => T | undefined {
    let last: {file: string; time: number; value: T} | undefined;
    return file => {
      if (!fs.existsSync(file)) return undefined;
      const time = fs.statSync(file).mtimeMs;
      if (last?.file !== file || last.time !== time) last = {file, time, value: make(file)};
      return last.value;
    };
  }

  const places = loaded(loadPlaces), areas = loaded(file => new TeamAreas(file));
  const claimData = loaded((file): {byId: Map<string, Claim>; index: SearchIndex} => {
    const claims: Claim[] = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {byId: new Map(claims.map(c => [c.id, c])), index: indexClaims(claims)};
  });
  const teams = loaded(file => new Map<string, {name: string; address: string; version: string}>(JSON.parse(fs.readFileSync(file, 'utf8')).map((t: any) => [t.id, {
    name: String(t.name).trim(),
    address: /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?$/i.test(t.ip) ? t.ip : '', // some teams have no server and list "-"
    version: /^\d[\w.+ -]{0,19}$/.test(t.version ?? '') ? t.version : '',
  }])));
  const BTE = 'https://api.buildtheearth.net/api/v1/';

  /** Undefined if the BTE API is down and there is no copy yet: the rest of an answer is still useful. */
  async function optional<T>(name: string, maxAgeHours: number, make: () => Promise<Uint8Array>, load: (file: string) => T | undefined): Promise<T | undefined> {
    try {
      return load(path.join(folders.cache, await cached(name, maxAgeHours, make)));
    } catch (error) {
      console.error(`Without ${name}:`, error);
      return undefined;
    }
  }
  const claimDetails = () => optional('claim-details.json', 6, async () => Buffer.from(JSON.stringify(readClaims(Buffer.from(await download(`${BTE}claims`, 120)).toString()))), claimData);

  /** Whose land a place is on, where to join them, and the claim there. */
  async function describe(lon: number, lat: number) {
    const owner = folders.areas && areas(folders.areas)?.owner(lon, lat);
    const [team, details, shapes] = await Promise.all([
      owner ? optional('teams.json', 6, () => download(`${BTE}buildteams`), teams).then(t => t?.get(owner)) : undefined,
      claimDetails(),
      optional('claims.geojson', 1, () => download(`${BTE}claims/geojson`), readFeatures),
    ]);
    const claim = shapes?.find(({feature, box}) => lon >= box[0] && lat >= box[1] && lon <= box[2] && lat <= box[3] && contains(flatten(feature.geometry), lon, lat))?.feature;
    return {team: team ?? null, claim: claim ? {name: details?.byId.get(String(claim.properties.id))?.name ?? '', finished: !!claim.properties.finished} : null};
  }

  let players = {time: 0, text: '{"players":[]}', packed: undefined as Promise<Buffer> | undefined, skins: new Set<string>()};
  let asking: Promise<void> | undefined;

  /** The players online now. However many visitors ask, the upload service is asked at most once per second. */
  async function online() {
    if (folders.players && Date.now() - players.time > 1000) {
      asking ??= download(folders.players).then(data => {
        const text = Buffer.from(data).toString();
        players = {time: Date.now(), text, packed: undefined, skins: new Set(JSON.parse(text).players.map((p: {skin: string}) => p.skin))};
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
  function sendFeatures(req: IncomingMessage, res: ServerResponse, url: URL, files: string[], filter: (f: Feature) => boolean = () => true) {
    const [w, s, e, n] = (url.searchParams.get('bbox') ?? '').split(',').map(Number);
    if (![w, s, e, n].every(Number.isFinite)) return fail(res, 400, 'bbox required');
    const features = files.flatMap(readFeatures).filter(({feature, box}) => box[2] >= w && box[0] <= e && box[3] >= s && box[1] <= n && filter(feature)).map(i => i.feature);
    return sendJson(req, res, JSON.stringify({type: 'FeatureCollection', features}));
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    // a path such as //host would otherwise be read as another server's address
    const url = new URL(`http://x${req.url!.startsWith('/') ? req.url : '/'}`), p = url.pathname;
    if (p.startsWith('/tiles/')) {
      // everything except the manifest has its content hash in the name
      await sendFile(req, res, folders.tiles, p.slice(6), {'Cache-Control': p === '/tiles/manifest.json' ? 'no-cache' : FOREVER, ...p.endsWith('.tile') && {'Content-Encoding': 'gzip'}});
      return true;
    }
    const tile = /^\/land\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})$/.exec(p);
    if (tile) {
      const [z, x, y] = tile.slice(1).map(Number);
      if (z > MAX_LEVEL || x >= 2 ** z || y >= 2 ** z) return fail(res, 404), true;
      visitors++;
      const name = await land(z, x, y).finally(() => visitors--);
      if (z < MAX_LEVEL) prepare(z + 1, x * 2, y * 2);
      await sendFile(req, res, folders.cache, `/${name}`, {'Content-Encoding': 'gzip', 'Cache-Control': DAY});
      return true;
    }
    const square = /^\/api\/borders\/(\d{1,2})\/(\d{1,4})\/(\d{1,4})$/.exec(p);
    if (square) {
      const [z, x, y] = square.slice(1).map(Number);
      if (z > MAX_BORDER_LEVEL || x >= 2 ** z || y >= 2 ** z) return fail(res, 404), true;
      await sendFile(req, res, folders.cache, `/${await borders(z, x, y)}`, {'Cache-Control': DAY});
      return true;
    }
    if (p === '/api/claims') {
      const name = await cached('claims.geojson', 1, () => download(`${BTE}claims/geojson`));
      await sendFeatures(req, res, url, [path.join(folders.cache, name)]);
      return true;
    }
    if (p === '/api/health') {
      const problems = await health();
      await sendJson(req, res, JSON.stringify({problems}), 'no-store');
      return true;
    }
    if (p === '/api/search') {
      const query = (url.searchParams.get('q') ?? '').slice(0, 100);
      const results = search(places(path.join(folders.cache, 'places.gz')), (await claimDetails())?.index, query);
      await sendJson(req, res, JSON.stringify({results}), 'public, max-age=3600');
      return true;
    }
    if (p === '/api/place') {
      const lon = parseFloat(url.searchParams.get('lon') ?? ''), lat = parseFloat(url.searchParams.get('lat') ?? '');
      if (!(Math.abs(lon) <= 180 && Math.abs(lat) <= 90)) return fail(res, 400, 'lon and lat required'), true;
      const answer = JSON.stringify(await describe(lon, lat));
      await sendJson(req, res, answer, 'public, max-age=3600');
      return true;
    }
    if (p === '/api/players') {
      const now = await online(), small = accepts(req) && now.text.length > 1000;
      const data = small ? await (now.packed ??= pack(now.text, {level: 5})) : now.text; // the same for everyone
      res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=1', Vary: 'Accept-Encoding', ...small && {'Content-Encoding': 'gzip'}});
      res.end(data);
      return true;
    }
    const skin = /^\/api\/skin\/([0-9a-f]{1,64})$/.exec(p)?.[1];
    if (skin) {
      // only skins in use, so that nobody can fill the disk with others
      if (!(await online()).skins.has(skin)) return fail(res, 404), true;
      await sendFile(req, res, folders.cache, `/${await cached(`skins/${skin}.png`, 1e6, () => downloadSkin(skin))}`, {'Cache-Control': DAY});
      return true;
    }
    if (p === '/api/roads') {
      const files = folders.roads && fs.existsSync(folders.roads) ? fs.readdirSync(folders.roads).filter(f => f.endsWith('.geojson')).map(f => path.join(folders.roads!, f)) : [];
      await sendFeatures(req, res, url, files, f => f.properties.layer === 'roads' && !f.properties.is_tunnel);
      return true;
    }
    return false;
  }

  /** What visitors are missing right now, in words for the people who run the map. */
  async function health(): Promise<string[]> {
    const problems: string[] = [], cache = (name: string) => path.join(folders.cache, name);
    if (!fs.existsSync(path.join(folders.tiles, 'manifest.json'))) problems.push('There are no converted builds to show');
    if (!fs.existsSync(cache('landcover-overview.gz'))) problems.push('The overview of the planet is missing: run "npm run overview"');
    if (!fs.existsSync(cache('places.gz'))) problems.push('Search has no towns: run "npm run places"');
    if (!folders.areas || !fs.existsSync(folders.areas)) problems.push('Places show no build team: AREAS_FILE is missing');
    await describe(0, 0); // starts a refresh of whatever is outdated
    for (const name of ['claims.geojson', 'claim-details.json', ...folders.areas ? ['teams.json'] : []]) {
      const hours = fs.existsSync(cache(name)) ? (Date.now() - fs.statSync(cache(name)).mtimeMs) / 3.6e6 : Infinity;
      if (hours > 24) problems.push(`${name} could not be refreshed from the BTE API ${hours === Infinity ? 'yet' : `for ${Math.floor(hours)} hours`}`);
    }
    if (!folders.players) problems.push('Players are not shown: PLAYERS_URL is not set');
    else await online().catch(() => problems.push('The list of players cannot be read'));
    return problems;
  }

  // the team areas and claims take seconds to read: do that before the first visitor needs them
  if (folders.areas) setTimeout(() => describe(0, 0).catch(error => console.error(error)));

  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    handle(req, res).then(done => done || next(), error => {
      console.error(req.url, error);
      if (res.headersSent) res.destroy();
      else fail(res, 502);
    });
  };
}

export {fail, sendFile, DAY, FOREVER};
