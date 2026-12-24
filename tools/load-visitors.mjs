// Acts like many people using the map at once and reports how long they wait.
// node load-visitors.mjs URL [VISITORS] [SECONDS] [SERVER_PROCESS_ID]
// Run it only against a server you own. It asks for ground tiles listed in CACHE_DIR, so that nothing is downloaded for it.
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import {monitorEventLoopDelay} from 'node:perf_hooks';

const [base, visitors = '200', seconds = '30', pid] = process.argv.slice(2);
if (!base) throw new Error('Usage: node load-visitors.mjs URL [VISITORS] [SECONDS] [SERVER_PROCESS_ID]');
const cacheDir = process.env.CACHE_DIR ?? fileURLToPath(new URL('../data/cache', import.meta.url));
const web = base.startsWith('https') ? https : http, agent = new web.Agent({keepAlive: true, maxSockets: Infinity});
const end = Date.now() + seconds * 1000, sleep = ms => new Promise(r => setTimeout(r, ms));
const pick = list => list[Math.floor(Math.random() * list.length)];
const kinds = new Map();
let failed = 0, bytes = 0;
const reasons = new Map();

function get(kind, path, etags) {
  return new Promise(resolve => {
    const start = performance.now(), headers = {'Accept-Encoding': 'gzip'};
    if (etags?.has(path)) headers['If-None-Match'] = etags.get(path);
    const done = error => {
      const k = kinds.get(kind) ?? kinds.set(kind, {times: [], bytes: 0}).get(kind);
      k.times.push(performance.now() - start);
      k.bytes += size;
      bytes += size;
      if (error) {
        failed++;
        reasons.set(`${kind}: ${error}`, (reasons.get(`${kind}: ${error}`) ?? 0) + 1);
      }
      resolve();
    };
    let size = 0;
    const request = web.get(base + path, {agent, headers, timeout: 30_000}, r => {
      r.on('data', d => size += d.length).on('end', () => {
        if (r.headers.etag) etags?.set(path, r.headers.etag);
        done(r.statusCode < 400 ? '' : r.statusCode);
      }).on('error', e => done(e.code));
    }).on('timeout', () => request.destroy(Object.assign(new Error(), {code: 'timeout'}))).on('error', e => done(e.code));
  });
}
const text = async path => (await fetch(base + path)).text();

// what there is to look at
const page = await text('/'), assets = [...page.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css|woff2))"/g)].map(m => m[1]);
const manifest = JSON.parse(await text('/tiles/manifest.json'));
const listCells = async () => manifest.cells ?? (await Promise.all(manifest.groups.slice(0, 20).map(async g => JSON.parse(await text(`/tiles/${g.uri}`)).cells))).flat();
const cells = (await listCells()).slice(0, 50), tiles = [];
for (const c of cells) tiles.push(...(await text(`/tiles/${c.uri}`)).matchAll(/tiles\/[0-9a-f/]+\.glb/g).map(m => `/tiles/${m[0]}`));
const elevation = fs.readdirSync(`${cacheDir}/elevation`).map(f => `/elevation/${f.replace('.png', '').replaceAll('_', '/')}`);
const ground = fs.readdirSync(`${cacheDir}/ground`).flatMap(z => fs.readdirSync(`${cacheDir}/ground/${z}`).map(f => `/ground/${z}/${f.replace('.gz', '').replace('_', '/')}`));
const words = ['brus', 'gent', 'new york', 'par', 'lon', 'tokyo', 'grand', 'san', 'ber', '50.85, 4.35'];

async function visit() {
  await sleep(Math.random() * Math.min(10_000, seconds * 300)); // people do not arrive in the same second
  const etags = new Map(), seen = new Set(), until = () => Date.now() < end;
  /** Six at a time, like a browser. Files that never change are asked for once. */
  const all = async list => {
    const queue = list.filter(([, path]) => !seen.has(path) && seen.add(path));
    await Promise.all(Array.from({length: 6}, async () => { while (queue.length && until()) await get(...queue.shift()); }));
  };
  const lon = 4.35 + Math.random() * 0.2, lat = 50.8 + Math.random() * 0.1;
  const claims = () => { const w = lon + Math.random() * 0.1; return get('claims', `/api/claims?bbox=${w - 0.1},${lat - 0.06},${w + 0.1},${lat + 0.06}`); };
  const start = performance.now();
  await all([['page', '/'], ...assets.map(a => ['page', a])]);
  await get('manifest', '/tiles/manifest.json', etags);
  await all([['page', `/tiles/${manifest.textures.uri}`], ['page', `/tiles/${manifest.textures.names}`], ...manifest.overview ? [['page', `/tiles/${manifest.overview}`]] : [], ...(manifest.groups ?? []).slice(0, 2).map(g => ['cells', `/tiles/${g.uri}`]), ...cells.slice(0, 4).map(c => ['cells', `/tiles/${c.uri}`]),
    ...Array.from({length: 30}, () => ['ground', pick(ground)]), ...Array.from({length: 30}, () => ['ground', pick(elevation)]), ...Array.from({length: 40}, () => ['builds', pick(tiles)])]);
  if (until()) opened.push(performance.now() - start);
  const poll = async (every, job) => { while (await sleep(every), until()) await job(); };
  await Promise.all([
    poll(3000, () => get('players', '/api/players')),
    poll(15_000, () => get('manifest', '/tiles/manifest.json', etags)),
    poll(5000, async () => {
      await all([...Array.from({length: 12}, () => ['builds', pick(tiles)]), ...Array.from({length: 6}, () => ['ground', pick(ground)])]);
      await claims();
      if (Math.random() < 0.3) await get('place', `/api/place?lon=${lon.toFixed(5)}&lat=${lat.toFixed(5)}`);
      if (Math.random() < 0.2) await get('search', `/api/search?q=${encodeURIComponent(pick(words))}`);
    }),
  ]);
}

const family = pid ? [pid, ...fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(' ').filter(Boolean)] : [];
const opened = [], own = monitorEventLoopDelay(), cpu = () => family.reduce((sum, p) => sum + fs.readFileSync(`/proc/${p}/stat`, 'utf8').split(') ')[1].split(' ').slice(11, 13).reduce((a, b) => a + +b, 0) / 100, 0);
own.enable();
const cpuBefore = cpu(), started = Date.now();
await Promise.all(Array.from({length: +visitors}, visit));
const took = (Date.now() - started) / 1000, at = (list, p) => list.length ? list.sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))] : NaN;
console.log('kind      requests  middle ms  slowest 5%  slowest 1%   KB each');
let requests = 0;
for (const [kind, {times, bytes}] of [...kinds].sort()) {
  requests += times.length;
  console.log(kind.padEnd(9), String(times.length).padStart(8), ...[0.5, 0.95, 0.99].map(p => at(times, p).toFixed(0).padStart(11)), (bytes / times.length / 1024).toFixed(1).padStart(9));
}
console.log(`${visitors} visitors: ${(requests / took).toFixed(0)} requests/s, ${(bytes / took / 1e6 * 8).toFixed(0)} Mbit/s, ${failed} failed, page complete after ${(at(opened, 0.5) / 1000).toFixed(1)} s (middle) and ${(at(opened, 0.95) / 1000).toFixed(1)} s (slowest 5%), ${opened.length} opened`);
if (pid) console.log(`server: ${((cpu() - cpuBefore) / took * 100).toFixed(0)}% of a core, ${family.reduce((sum, p) => sum + /VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${p}/status`, 'utf8'))[1] / 1024, 0).toFixed(0)} MB`);
console.log(`this tool was itself late by ${(own.percentile(99) / 1e6).toFixed(0)} ms at worst 1%`);
for (const [r, n] of reasons) console.log(`failed ${n}x ${r}`);
process.exit(failed ? 1 : 0);
