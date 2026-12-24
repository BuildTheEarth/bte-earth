import fs from 'node:fs';
import path from 'node:path';
import type {ServerResponse} from 'node:http';
import {defineConfig, type Plugin} from 'vite';

const root = import.meta.dirname;
const cesium = path.join(root, 'node_modules/cesium/Build/Cesium');
const data = path.resolve(root, '../data');
const TYPES: Record<string, string> = {'.json': 'application/json', '.geojson': 'application/json', '.png': 'image/png', '.glb': 'model/gltf-binary', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.xml': 'text/xml', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml'};

function sendFile(res: ServerResponse, base: string, url: string, next: () => void) {
  const file = path.normalize(path.join(base, decodeURIComponent(url.split('?')[0])));
  if (!file.startsWith(base + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.statusCode = 404;
    return res.end();
  }
  const ext = path.extname(file);
  res.setHeader('Content-Type', TYPES[ext] ?? 'application/octet-stream');
  if (ext === '.glb' && base.endsWith('tiles')) res.setHeader('Content-Encoding', 'gzip');
  // everything except the manifest has its content hash in the name
  if (base.endsWith('tiles')) res.setHeader('Cache-Control', file.endsWith('manifest.json') ? 'no-cache' : 'public, max-age=31536000, immutable');
  fs.createReadStream(file).on('error', next).pipe(res);
}

/** Downloads a file once and keeps a copy on disk, so development does not hammer outside services. */
async function cached(upstream: string, name: string, maxAgeHours: number): Promise<string> {
  const file = path.join(data, 'cache', name);
  if (!fs.existsSync(file) || Date.now() - fs.statSync(file).mtimeMs > maxAgeHours * 3.6e6) {
    const r = await fetch(upstream);
    if (!r.ok) throw new Error(`${upstream}: ${r.status}`);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  }
  return file;
}

interface Feature {
  properties: Record<string, unknown>;
  geometry: {coordinates: unknown};
  box?: number[];
}
const collections = new Map<string, {time: number; features: Feature[]}>();

function readFeatures(file: string): Feature[] {
  const time = fs.statSync(file).mtimeMs;
  let entry = collections.get(file);
  if (entry?.time !== time) {
    entry = {time, features: JSON.parse(fs.readFileSync(file, 'utf8')).features};
    for (const f of entry.features) {
      f.box = [Infinity, Infinity, -Infinity, -Infinity];
      const visit = (c: any) => {
        if (Array.isArray(c[0])) return c.forEach(visit);
        f.box = [Math.min(f.box![0], c[0]), Math.min(f.box![1], c[1]), Math.max(f.box![2], c[0]), Math.max(f.box![3], c[1])];
      };
      visit(f.geometry.coordinates);
    }
    collections.set(file, entry);
  }
  return entry!.features;
}

/** Sends the features that overlap ?bbox=west,south,east,north as GeoJSON. */
function sendFeatures(res: ServerResponse, url: string, files: string[], filter: (f: Feature) => boolean) {
  const [w, s, e, n] = (new URL(url, 'http://x').searchParams.get('bbox') ?? '').split(',').map(Number);
  if (![w, s, e, n].every(Number.isFinite)) {
    res.statusCode = 400;
    return res.end('bbox required');
  }
  const features = files.flatMap(readFeatures).filter(f => filter(f) && f.box![2] >= w && f.box![0] <= e && f.box![3] >= s && f.box![1] <= n)
    .map(({box: _, ...f}) => ({type: 'Feature', ...f}));
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({type: 'FeatureCollection', features}));
}

/** Stand-in for the future API and CDN. */
function devBackend(): Plugin {
  return {
    name: 'bte-earth-dev-backend',
    configureServer(server) {
      server.middlewares.use('/cesium', (req, res, next) => sendFile(res, cesium, req.url!, next));
      server.middlewares.use('/tiles', (req, res, next) => sendFile(res, path.join(data, 'tiles'), req.url!, next));
      server.middlewares.use('/elevation', (req, res, next) => {
        const m = /^\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(req.url!);
        if (!m) return next();
        cached(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${m[1]}/${m[2]}/${m[3]}.png`, `elevation/${m[1]}_${m[2]}_${m[3]}.png`, 1e6)
          .then(file => sendFile(res, path.join(data, 'cache'), path.relative(path.join(data, 'cache'), file), next)).catch(next);
      });
      server.middlewares.use('/api/claims', (req, res, next) => {
        cached('https://api.buildtheearth.net/api/v1/claims/geojson', 'claims.geojson', 1)
          .then(file => sendFeatures(res, req.url!, [file], () => true)).catch(next);
      });
      server.middlewares.use('/api/roads', (req, res) => {
        const folder = path.join(data, 'fixtures');
        const files = fs.readdirSync(folder).filter(f => f.endsWith('.geojson')).map(f => path.join(folder, f));
        sendFeatures(res, req.url!, files, f => f.properties.layer === 'roads' && !f.properties.is_tunnel);
      });
    },
  };
}

export default defineConfig({
  root,
  define: {CESIUM_BASE_URL: JSON.stringify('/cesium/')},
  plugins: [devBackend()],
  build: {chunkSizeWarningLimit: 6000},
});
