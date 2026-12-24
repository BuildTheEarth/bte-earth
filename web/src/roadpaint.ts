import './node-buffer';
import {BTE_PROJECTION} from 'bte-projection';

/** A line in a map tile, in 1/4096 of its width. */
interface Road {kind: number; tunnel: boolean; ramp: boolean; points: Int32Array; box: [number, number, number, number]}
/** Metres wide, fewest pixels wide, and colours. The same order as KINDS in api/src/roads.ts. */
interface Style {wide: number; least: number; fill: string; edge?: string; dash?: number[]; from: number}

const YELLOW = '#fcd55f', YELLOW_EDGE = '#c98f1d', PALE = '#fff0b8', PALE_EDGE = '#bfa45a', WHITE = '#ffffff', GREY = '#7f8a96';
/** `from`: only drawn when a pixel is at most this many metres. */
const STYLES: Style[] = [
  {wide: 12, least: 2.6, fill: YELLOW, edge: YELLOW_EDGE, from: 1e9},
  {wide: 11, least: 2.2, fill: YELLOW, edge: YELLOW_EDGE, from: 1500},
  {wide: 10, least: 2, fill: PALE, edge: PALE_EDGE, from: 400},
  {wide: 9, least: 1.7, fill: WHITE, edge: GREY, from: 150},
  {wide: 8, least: 1.5, fill: WHITE, edge: GREY, from: 80},
  {wide: 6.5, least: 1.1, fill: WHITE, edge: GREY, from: 30},
  {wide: 3.5, least: 0.8, fill: '#eef1f4', edge: GREY, from: 4},
  {wide: 1.3, least: 0.7, fill: 'rgba(255, 255, 255, 0.75)', dash: [4, 4], from: 2.5},
  {wide: 1.6, least: 0.9, fill: '#6b7480', dash: [7, 3], from: 80},
];
const UNITS = 4096, TUNNEL = 16, RAMP = 32, DEEPEST = 14;

const known = new Map<string, Promise<Road[]>>();
function roads(z: number, x: number, y: number): Promise<Road[]> {
  const n = 2 ** z, key = `${z}/${(x % n + n) % n}/${y}`;
  let list = known.get(key);
  if (list) return list;
  list = (async () => {
    if (y < 0 || y >= n) return [];
    const r = await fetch(`/api/roads/${key}`);
    if (!r.ok) throw new Error(`Roads ${key}: ${r.status}`);
    return (await r.json() as number[][]).map(([code, ...steps]) => {
      const points = Int32Array.from(steps), box: Road['box'] = [Infinity, Infinity, -Infinity, -Infinity];
      for (let i = 0; i < points.length; i++) {
        if (i > 1) points[i] += points[i - 2];
        box[i & 1] = Math.min(box[i & 1], points[i]);
        box[2 + (i & 1)] = Math.max(box[2 + (i & 1)], points[i]);
      }
      return {kind: code & 15, tunnel: !!(code & TUNNEL), ramp: !!(code & RAMP), points, box};
    });
  })();
  list.catch(() => known.delete(key));
  known.set(key, list);
  if (known.size > 60) known.delete(known.keys().next().value!);
  return list;
}

/** Turns a position on the whole map, in units of a level, into pixels: [a, b, c, d, e, f] as in setTransform. */
type Affine = [number, number, number, number, number, number];

/**
 * Draws every road that touches the picture.
 * @param west, north, east, south what the picture covers, in map tiles of this level
 * @param metres size of a pixel
 */
async function draw(g: OffscreenCanvasRenderingContext2D, z: number, [west, north, east, south]: number[], m: Affine, metres: number, sharp: number): Promise<boolean> {
  const jobs: Promise<{list: Road[]; x: number; y: number}>[] = [], margin = 0.01;
  for (let y = Math.floor(north - margin); y <= Math.floor(south + margin); y++) for (let x = Math.floor(west - margin); x <= Math.floor(east + margin); x++) jobs.push(roads(z, x, y).then(list => ({list, x, y})));
  const groups = new Map<number, {road: Road; x: number; y: number}[]>();
  for (const {list, x, y} of await Promise.all(jobs)) for (const road of list) {
    if (STYLES[road.kind].from < metres * sharp) continue;
    if (x + road.box[2] / UNITS < west - margin || x + road.box[0] / UNITS > east + margin || y + road.box[3] / UNITS < north - margin || y + road.box[1] / UNITS > south + margin) continue;
    const group = road.kind * 4 + (road.ramp ? 1 : 0) + (road.tunnel ? 2 : 0);
    const members = groups.get(group);
    if (members) members.push({road, x, y});
    else groups.set(group, [{road, x, y}]);
  }
  if (!groups.size) return false;
  // small roads first, so that big ones lie on top; all edges before all surfaces, so that crossings are open
  const order = [...groups.keys()].sort((a, b) => (b >> 2) - (a >> 2) || (a & 3) - (b & 3));
  const paths = new Map(order.map(group => {
    const path = new Path2D();
    for (const {road: {points}, x, y} of groups.get(group)!) for (let i = 0; i < points.length; i += 2) {
      const u = x + points[i] / UNITS, v = y + points[i + 1] / UNITS, px = m[0] * u + m[2] * v + m[4], py = m[1] * u + m[3] * v + m[5];
      if (i) path.lineTo(px, py);
      else path.moveTo(px, py);
    }
    return [group, path];
  }));
  g.lineJoin = 'round';
  const width = (group: number) => {
    const s = STYLES[group >> 2];
    // thinner from high above, where there are many close together
    const far = Math.max(0.45, Math.min(1, 1.35 - 0.15 * Math.log2(Math.max(1, metres * sharp / 8))));
    return Math.max(s.wide / metres, s.least * far * sharp) * (group & 1 ? 0.7 : 1);
  };
  for (const edges of [true, false]) for (const group of order) {
    const s = STYLES[group >> 2], tunnel = !!(group & 2), w = width(group);
    if (edges && (!s.edge || tunnel)) continue;
    g.globalAlpha = tunnel ? 0.45 : 1;
    // open ends would show as a line across the road where the picture goes on, so edges end flat
    g.lineCap = edges || s.dash ? 'butt' : 'round';
    g.setLineDash(!edges && s.dash ? s.dash.map(d => d * w * 0.8) : []);
    g.strokeStyle = edges ? s.edge! : s.fill;
    g.lineWidth = edges ? w + 2 * Math.max((s.wide > 5 ? 0.9 : 0.6) * sharp, 0.7 / metres) : w;
    g.stroke(paths.get(group)!);
  }
  g.globalAlpha = 1;
  return true;
}

/** Roads for a map tile of the globe. */
export async function roadImage(z: number, x: number, y: number, size: number): Promise<ImageBitmap> {
  // map tiles are made to be shown twice as large as those of the globe
  const from = Math.min(DEEPEST, Math.max(0, z - 1)), scale = 2 ** (from - z), box = [x * scale, y * scale, (x + 1) * scale, (y + 1) * scale], k = size / scale;
  const canvas = new OffscreenCanvas(size, size), g = canvas.getContext('2d', {willReadFrequently: true})!;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 0.5) / 2 ** z)));
  const any = z > 4 && await draw(g, from, box, [k, 0, 0, k, -box[0] * k, -box[1] * k], 40_075_017 * Math.cos(lat) / 2 ** z / size, size / 256);
  // not multiplied by its transparency, and bottom-up, as Cesium expects
  return createImageBitmap(any ? g.getImageData(0, 0, size, size) : new ImageData(1, 1), {premultiplyAlpha: 'none', imageOrientation: 'flipY'});
}

const mercator = (lat: number) => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2;

/**
 * Roads for a square of blocks, or nothing if there are none.
 * @param tops the upward faces of a square with builds, as in Mesh.rects; roads are not painted on roofs
 * @param unit metres per vertical unit
 */
export async function roadSquare(x0: number, z0: number, level: number, size: number, tops: ArrayBuffer | undefined, unit: number): Promise<ImageBitmap | null> {
  const CELLS = 128, cell = 2 ** level, wide = CELLS * cell, z = level > 4 ? 12 : level > 3 ? 13 : DEEPEST, n = 2 ** z;
  const corners: [number, number][] = [];
  try {
    for (const [x, y] of [[0, 0], [wide, 0], [0, wide], [wide, wide]]) {
      const geo = BTE_PROJECTION.toGeo({x: x0 + x, y: z0 + y}), back = BTE_PROJECTION.fromGeo(geo);
      if (Math.abs(back.x - x0 - x) + Math.abs(back.y - z0 - y) > 10) return null;
      corners.push([(geo.lon + 180) / 360 * n, mercator(geo.lat) * n]);
    }
  } catch {
    return null; // the projection has a cut here
  }
  // over such a short distance, both maps differ by a turn and a scale
  const [o, e, s, far] = corners, a = (e[0] - o[0] + far[0] - s[0]) / 2, b = (e[1] - o[1] + far[1] - s[1]) / 2, c = (s[0] - o[0] + far[0] - e[0]) / 2, d = (s[1] - o[1] + far[1] - e[1]) / 2;
  const mid = [0, 1].map(i => (o[i] + e[i] + s[i] + far[i]) / 4), det = a * d - b * c;
  if (Math.abs(a) + Math.abs(c) > 4) return null;
  const m: Affine = [d / det * size, -b / det * size, -c / det * size, a / det * size, 0, 0];
  m[4] = size / 2 - m[0] * mid[0] - m[2] * mid[1];
  m[5] = size / 2 - m[1] * mid[0] - m[3] * mid[1];
  const canvas = new OffscreenCanvas(size, size), g = canvas.getContext('2d')!;
  const us = corners.map(p => p[0]), vs = corners.map(p => p[1]);
  if (!await draw(g, z, [Math.min(...us), Math.min(...vs), Math.max(...us), Math.max(...vs)], m, wide / size, size / 512)) return null;

  if (!tops) return canvas.transferToImageBitmap();
  // what stands higher than the lowest place around it is a house or a tree and not a street
  const top = new Float32Array(CELLS * CELLS).fill(NaN), view = new DataView(tops);
  for (let i = 0; i < tops.byteLength; i += 16) {
    const h = view.getUint16(i, true) / 16 * unit, y = view.getUint16(i + 2, true), x = view.getUint8(i + 4), right = Math.min(CELLS - 1, x + view.getUint8(i + 5)), bottom = Math.min(CELLS - 1, y + view.getUint8(i + 6));
    for (let r = y; r <= bottom; r++) for (let q = x; q <= right; q++) if (!(top[r * CELLS + q] >= h)) top[r * CELLS + q] = h;
  }
  const reach = Math.max(1, Math.ceil(4 / cell)), limit = 3 + reach * cell * 0.5;
  // the lowest around each cell: first along rows, then along columns
  const lowest = (from: Float32Array, step: number, across: number) => from.map((_, i) => {
    const at = across === 1 ? i % CELLS : Math.floor(i / CELLS);
    let low = Infinity;
    for (let k = Math.max(-reach, -at); k <= Math.min(reach, CELLS - 1 - at); k++) if (from[i + k * step] < low) low = from[i + k * step];
    return low;
  });
  const low = lowest(lowest(top, 1, 1), CELLS, 2), k = size / CELLS;
  for (let r = 0; r < CELLS; r++) for (let q = 0; q < CELLS; q++) {
    let end = q;
    while (end < CELLS && top[r * CELLS + end] - low[r * CELLS + end] > limit) end++;
    if (end > q) g.clearRect(q * k, r * k, (end - q) * k, k);
    q = end;
  }
  return canvas.transferToImageBitmap();
}
