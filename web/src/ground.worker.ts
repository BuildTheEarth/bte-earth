// Draws the ground between the builds as Minecraft blocks, and prepares its heights. Runs outside the page's main thread.
import './node-buffer';
import {BTE_PROJECTION} from 'bte-projection';

export interface Setup {
  textures: string;
  names: string;
  columns: number;
  overview: string;
  groups: string[];
}
export type Request = {id: number; kind: 'setup'; setup: Setup} | {id: number; kind: 'image' | 'heights'; x: number; y: number; z: number; samples: number};
export type Reply = {id: number; result?: ImageBitmap | Float32Array | null; error?: string};

const SIZE = 256;
const ELEVATION_LEVEL = 14, COVER_LEVEL = 13;
/** Under converted chunks the ground is lowered, so it never shows through them. */
const SINK = 40;
const CELL = 4096, TILE = 128, MAP = CELL / 8, GROUP = CELL * 32, VIEW = 16;
/** Up to these levels a cell is one colour, or its small picture. Deeper ones use the exact outline and a large picture. */
const FAR_LEVEL = 7, MIDDLE_LEVEL = 10;

// ---------------------------------------------------------------- sources

function remember<T>(limit: number, load: (key: string) => Promise<T>) {
  const known = new Map<string, Promise<T>>();
  return (key: string) => {
    let value = known.get(key);
    if (!value) {
      value = load(key);
      value.catch(() => known.delete(key));
      known.set(key, value);
      if (known.size > limit) known.delete(known.keys().next().value!);
    }
    return value;
  };
}

async function get(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r;
}

async function pixels(url: string) {
  const image = await createImageBitmap(await (await get(url)).blob(), {colorSpaceConversion: 'none', premultiplyAlpha: 'none'});
  const context = new OffscreenCanvas(image.width, image.height).getContext('2d', {willReadFrequently: true})!;
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, image.width, image.height);
}

const elevation = remember(80, async key => {
  const {data} = await pixels(`/elevation/${key}`), out = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < out.length; i++) out[i] = data[i * 4] * 256 + data[i * 4 + 1] + data[i * 4 + 2] / 256 - 32768;
  return out;
});
const landCover = remember(80, async key => new Uint8Array(await (await get(`/ground/${key}`)).arrayBuffer()));

/** Finds the source tile for a tile that may be deeper than the source goes. */
function source(z: number, x: number, y: number, deepest: number) {
  const shift = Math.max(0, z - deepest), n = 2 ** shift;
  return {key: `${z - shift}/${x >> shift}/${y >> shift}`, scale: 1 / n, left: (x % n) / n * SIZE, top: (y % n) / n * SIZE};
}

// ---------------------------------------------------------------- converted worlds

/** Corner on the BTE grid, and what is known about it at the level of detail in use. */
interface Cell {x: number; z: number; color?: number; filled?: number; map?: string; view?: Uint8Array; footprint?: Uint8Array}
const square = (x: number, z: number, size: number) => `${Math.floor(x / size)},${Math.floor(z / size)}`;

/** Finds cells by position. Worlds may be shifted by any distance, so a cell is listed under every square it touches. */
class Cells {
  private readonly squares = new Map<string, Cell[]>();

  constructor(list: Iterable<Cell>) {
    for (const c of list) for (const key of new Set([square(c.x, c.z, CELL), square(c.x + CELL - 1, c.z, CELL), square(c.x, c.z + CELL - 1, CELL), square(c.x + CELL - 1, c.z + CELL - 1, CELL)])) {
      const known = this.squares.get(key);
      if (known) known.push(c);
      else this.squares.set(key, [c]);
    }
  }

  get empty() {
    return !this.squares.size;
  }

  /** The cell with converted chunks at this block, if any. */
  at(x: number, z: number): Cell | undefined {
    for (const c of this.squares.get(square(x, z, CELL)) ?? []) {
      const dx = x - c.x, dz = z - c.z;
      if (dx < 0 || dz < 0 || dx >= CELL || dz >= CELL) continue;
      if (c.footprint) {
        const i = Math.floor(dz / TILE) * 32 + Math.floor(dx / TILE);
        if (c.footprint[i >> 3] >> (i & 7) & 1) return c;
      } else return c;
    }
  }
}
const NOTHING = new Cells([]);

let overview = NOTHING;
/** Address of each group's file, by its square. */
let groups = new Map<string, string>();

const bytes = (base64: string) => Uint8Array.from(atob(base64), s => s.charCodeAt(0));
const readGroup = remember(100, async uri => {
  const r = await fetch(`/tiles/${uri}`);
  if (r.status === 404) return NOTHING; // replaced long ago; the next redraw uses the new one
  if (!r.ok) throw new Error(`${uri}: ${r.status}`);
  return new Cells((await r.json()).cells.map((c: {map: string; origin: [number, number]; view: string; footprint: string}) => ({x: c.origin[0], z: c.origin[1], map: c.map, view: bytes(c.view), footprint: bytes(c.footprint)})));
});
const topView = remember(48, async uri => new Uint32Array((await pixels(`/tiles/${uri}`)).data.buffer));

async function readOverview(uri: string) {
  const data = new DataView(await (await get(`/tiles/${uri}`)).arrayBuffer()), list: Cell[] = [];
  for (let i = 0; i < data.byteLength; i += 12) if (data.getUint8(i + 11))
    list.push({x: data.getInt32(i, true), z: data.getInt32(i + 4, true), color: data.getUint32(i + 8, true) | 0xFF000000, filled: data.getUint8(i + 11) / 255});
  return new Cells(list);
}

/** The cells that a map tile can show. */
async function cellsIn(z: number, locate: ReturnType<typeof blockGrid>): Promise<Pick<Cells, 'at' | 'empty'>> {
  if (z <= FAR_LEVEL) return overview;
  // look around each point of a grid, at least as far as the next one
  const at = new Float64Array(2), reach = Math.max(CELL, 40075017 / 2 ** z / GRID), wanted = new Set<string>();
  if (groups.size) for (let r = 0; r <= GRID; r++) for (let c = 0; c <= GRID; c++) if (locate(r / GRID, c / GRID, at))
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) wanted.add(square(at[0] + dx * reach, at[1] + dz * reach, GROUP));
  const found = (await Promise.all([...wanted].filter(key => groups.has(key)).map(key => readGroup(groups.get(key)!)))).filter(g => !g.empty);
  if (found.length < 2) return found[0] ?? NOTHING;
  return {
    empty: false,
    at(x, z) {
      for (const g of found) {
        const c = g.at(x, z);
        if (c) return c;
      }
    },
  };
}

// ---------------------------------------------------------------- position

const lonOf = (z: number, x: number) => x / 2 ** z * 360 - 180;
const latOf = (z: number, y: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) * 180 / Math.PI;

const GRID = 8;
/**
 * Block position inside a map tile. Projecting every pixel would be slow, so an 8 x 8 grid is projected and
 * filled in between; the error is below a tenth of a block wherever single blocks can be seen.
 */
function blockGrid(z: number, x: number, y: number) {
  const px = new Float64Array((GRID + 1) ** 2), pz = new Float64Array((GRID + 1) ** 2);
  for (let r = 0; r <= GRID; r++) for (let c = 0; c <= GRID; c++) {
    const i = r * (GRID + 1) + c;
    try {
      const p = BTE_PROJECTION.fromGeo({lon: lonOf(z, x + c / GRID), lat: latOf(z, y + r / GRID)});
      px[i] = p.x;
      pz[i] = p.y;
    } catch {
      px[i] = pz[i] = NaN;
    }
  }
  const spacing = 40075017 / 2 ** z / GRID * 3;
  return (fx: number, fy: number, out: Float64Array) => {
    const c = Math.min(GRID - 1, Math.floor(fx * GRID)), r = Math.min(GRID - 1, Math.floor(fy * GRID)), u = fx * GRID - c, v = fy * GRID - r, i = r * (GRID + 1) + c, j = i + GRID + 1;
    // the projection cuts the planet into pieces; never fill in across a cut
    if (!(Math.abs(px[i] - px[j + 1]) + Math.abs(pz[i] - pz[j + 1]) + Math.abs(px[i + 1] - px[j]) + Math.abs(pz[i + 1] - pz[j]) < spacing * 2)) return false;
    out[0] = (px[i] * (1 - u) + px[i + 1] * u) * (1 - v) + (px[j] * (1 - u) + px[j + 1] * u) * v;
    out[1] = (pz[i] * (1 - u) + pz[i + 1] * u) * (1 - v) + (pz[j] * (1 - u) + pz[j + 1] * u) * v;
    return true;
  };
}

// ---------------------------------------------------------------- blocks

const TREES = 10, SHRUBS = 20, GRASS = 30, CROPS = 40, BUILT = 50, BARE = 60, SNOW = 70, WATER = 80, WETLAND = 90, MANGROVES = 95, MOSS = 100;
/** Waters whose surface lies below sea level: west, south, east, north, height. */
const LOW_WATERS = [[46, 36, 55, 48, -28], [35.3, 31, 35.7, 31.9, -430], [35.4, 32.6, 35.7, 33, -211], [-116.3, 33, -115.5, 33.7, -70], [42.3, 11.5, 42.6, 11.8, -155], [88.9, 42.5, 89.6, 42.8, -154]];

/** Real heights on land, a flat surface on water. */
function surface(height: number, cover: number, lon: number, lat: number) {
  const water = cover === WATER || cover === 0;
  if (height >= 0 || !water) return height;
  for (const [w, s, e, n, level] of LOW_WATERS) if (lon > w && lon < e && lat > s && lat < n) return level;
  return 0;
}

interface Block {texture: number; tint: number}
interface Textures {
  atlas: Uint32Array;
  width: number;
  columns: number;
  average: Uint32Array;
  index: Record<string, number>;
  solid: number[];
  grass: number[];
  foliage: number[];
}
let textures: Textures | undefined;

function block(name: string, tint = 0xFFFFFF): Block {
  const i = textures!.index[name] ?? textures!.index['stone'] ?? 0;
  return {texture: textures!.solid[i] ?? 0, tint};
}

const noise = (x: number, y: number) => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
  h = Math.imul(h ^ h >>> 13, 1274126177);
  return ((h ^ h >>> 16) >>> 0) / 4294967296;
};
/** Noise that changes gradually, over about one unit. */
const smooth = (x: number, y: number) => {
  const ix = Math.floor(x), iy = Math.floor(y), u = x - ix, v = y - iy, a = u * u * (3 - 2 * u), b = v * v * (3 - 2 * v);
  return (noise(ix, iy) * (1 - a) + noise(ix + 1, iy) * a) * (1 - b) + (noise(ix, iy + 1) * (1 - a) + noise(ix + 1, iy + 1) * a) * b;
};

/** Minecraft's cold, normal and warm water, blended so that the sea has no visible climate borders. */
function waterTint(heat: number) {
  const [a, b, f] = heat < 0.6 ? [[0x3D, 0x57, 0xD6], [0x3F, 0x76, 0xE4], heat / 0.6] as const : [[0x3F, 0x76, 0xE4], [0x44, 0xAF, 0xF5], (heat - 0.6) / 0.4] as const;
  return a.reduce((rgb, v, i) => rgb << 8 | Math.round(v + (b[i] - v) * f), 0);
}

/** Every block the ground can consist of, for one climate. */
function makePalette(heat: number) {
  const t = textures!;
  const biome = (map: number[], rain: number) => map.length ? map[Math.floor((1 - rain * heat) * 31.99) * 32 + Math.floor((1 - heat) * 31.99)] : 0x79C05A;
  const lush = block('grass_block_top', biome(t.grass, 0.6)), dry = block('grass_block_top', biome(t.grass, 0.25)), leafTint = biome(t.foliage, 0.6);
  const leaves = heat < 0.4 ? [block('spruce_leaves', 0x619961), block('spruce_leaves', 0x619961), block('birch_leaves', 0x80A755)]
    : heat > 0.95 ? [block('jungle_leaves', leafTint), block('jungle_leaves', leafTint), block('oak_leaves', leafTint)]
    : [block('oak_leaves', leafTint), block('dark_oak_leaves', leafTint), block('birch_leaves', 0x80A755)];
  return {
    lush, dry, leaves,
    moss: block('moss_block'), dirt: block('coarse_dirt'), podzol: block('podzol_top'), farmland: block('farmland_moist'), hay: block('hay_block_top'),
    paving: [block('stone_bricks'), block('andesite'), block('smooth_stone'), block('gravel'), block('light_gray_concrete')],
    roofs: [block('bricks'), block('deepslate_tiles'), block('terracotta')],
    sand: block('sand'), redSand: block('red_sand'), stone: block('stone'), gravel: block('gravel'), snow: block('snow'), ice: block('packed_ice'),
    water: block('water_still', waterTint(heat)), mud: block('mud'), mangrove: block('mangrove_leaves', 0x92C648),
  };
}
const palettes = new Map<number, ReturnType<typeof makePalette>>();

/** Warmth from 0 (polar) to 1 (tropical), like Minecraft's biome temperature. */
const heatAt = (lat: number, height: number) => Math.max(0, Math.min(1, (28 - 0.0075 * lat * lat - 0.0065 * Math.max(0, height) + 5) / 30));

/**
 * Chooses the block for a land cover class.
 * @param x, z  block position, used for patterns
 * @param slope height difference per block
 */
function choose(cover: number, heat: number, lat: number, height: number, slope: number, x: number, z: number, far: boolean): Block {
  const step = Math.round(heat * 40);
  let p = palettes.get(step);
  if (!p) palettes.set(step, p = makePalette(step / 40));
  const n = noise(x, z), patch = smooth(x / 11, z / 11);
  if (cover === 0) cover = height <= 0 ? WATER : Math.abs(lat) > 60 ? SNOW : height < 3 ? BARE : GRASS;
  if (slope > 1.1 && cover !== WATER && cover !== BUILT) return cover === SNOW && n < 0.5 ? p.snow : n < 0.8 ? p.stone : p.gravel;
  switch (cover) {
    case TREES: {
      if (smooth(x / 5, z / 5) < 0.3) return heat < 0.4 && n < 0.4 ? p.podzol : p.lush;
      return p.leaves[Math.min(2, Math.floor(noise(Math.floor(x / 6 + patch), Math.floor(z / 6 + patch)) * 3))];
    }
    case SHRUBS: return patch > 0.68 ? p.leaves[0] : patch < 0.25 ? p.dirt : p.dry;
    case GRASS: return n < 0.02 ? p.dirt : p.lush;
    case CROPS: {
      if (far) return n < 0.12 ? p.hay : n < 0.2 ? p.dirt : n < 0.5 ? p.moss : p.lush;
      // fields: long rectangles with different crops
      const f = noise(Math.floor(x / 90), Math.floor(z / 60));
      if (((x % 90) + 90) % 90 < 2 || ((z % 60) + 60) % 60 < 2) return p.lush;
      return f < 0.3 ? (z & 7) === 0 ? p.dirt : p.farmland : f < 0.42 ? p.hay : f < 0.6 ? p.moss : p.lush;
    }
    case BUILT: {
      // blocks of houses with streets between them, bent so that they do not form a grid
      const u = x + smooth(x / 90, z / 90) * 28, v = z + smooth(z / 90 + 50, x / 90) * 28;
      const k = noise(Math.floor(u / 16), Math.floor(v / 22));
      if (((u % 16) + 16) % 16 < 4 || ((v % 22) + 22) % 22 < 4) return p.paving[4];
      if (far) return p.paving[k < 0.5 ? 0 : 1];
      return k < 0.3 ? p.roofs[Math.floor(k / 0.1)] : k < 0.6 ? p.lush : p.paving[Math.floor((k - 0.6) / 0.4 * 4.99)];
    }
    case BARE: return heat > 0.62 ? (patch > 0.9 ? p.redSand : p.sand) : height < 6 ? p.sand : n < 0.35 ? p.gravel : p.stone;
    case SNOW: return n < 0.03 ? p.ice : p.snow;
    case WETLAND: return patch < 0.35 ? p.water : patch < 0.5 ? p.mud : p.lush;
    case MANGROVES: return patch < 0.3 ? p.water : patch < 0.4 ? p.mud : p.mangrove;
    case MOSS: return patch < 0.4 ? p.stone : p.moss;
    default: return p.water;
  }
}

async function setup(s: Setup) {
  const [image, names, colors] = await Promise.all([pixels(`/tiles/${s.textures}`), get(`/tiles/${s.names}`).then(r => r.json()), readOverview(s.overview)]);
  const atlas = new Uint32Array(image.data.buffer), rows = image.height / 16, average = new Uint32Array(rows * s.columns);
  for (let i = 0; i < average.length; i++) {
    let r = 0, g = 0, b = 0;
    for (let k = 0; k < 256; k++) {
      const c = atlas[(Math.floor(i / s.columns) * 16 + (k >> 4)) * image.width + i % s.columns * 16 + (k & 15)];
      r += c & 255;
      g += c >> 8 & 255;
      b += c >> 16 & 255;
    }
    average[i] = r >> 8 | g >> 8 << 8 | b >> 8 << 16;
  }
  textures = {atlas, width: image.width, columns: s.columns, average, ...names};
  palettes.clear();
  overview = colors;
  groups = new Map(s.groups.map(uri => [/groups\/(-?\d+)_(-?\d+)\./.exec(uri)!.slice(1).join(), uri]));
}

// ---------------------------------------------------------------- output

async function heights(z: number, x: number, y: number, samples: number): Promise<Float32Array> {
  const h = source(z, x, y, ELEVATION_LEVEL), k = source(z, x, y, COVER_LEVEL);
  const locate = blockGrid(z, x, y), at = new Float64Array(2), out = new Float32Array(samples * samples);
  // seen from so far away that the overview is used, nothing can show through
  const [elevations, covers, cells] = await Promise.all([elevation(h.key), landCover(k.key), z <= FAR_LEVEL ? NOTHING : cellsIn(z, locate)]);
  const lat = latOf(z, y + 0.5), spacing = 40075017 / 2 ** z / samples * Math.cos(lat * Math.PI / 180), margin = spacing < TILE ? spacing : 0;
  for (let r = 0; r < samples; r++) for (let c = 0; c < samples; c++) {
    const fx = c / (samples - 1), fy = r / (samples - 1);
    const height = surface(sample(elevations, h.left + fx * h.scale * SIZE, h.top + fy * h.scale * SIZE),
      covers[Math.min(255, Math.floor(k.top + fy * k.scale * SIZE)) * SIZE + Math.min(255, Math.floor(k.left + fx * k.scale * SIZE))], lonOf(z, x + fx), latOf(z, y + fy));
    const hidden = !cells.empty && locate(fx, fy, at) && cells.at(at[0], at[1])
      && (!margin || cells.at(at[0] - margin, at[1]) && cells.at(at[0] + margin, at[1]) && cells.at(at[0], at[1] - margin) && cells.at(at[0], at[1] + margin));
    out[r * samples + c] = hidden ? height - SINK : height;
  }
  return out;
}

/** Height between pixels. */
function sample(h: Float32Array, x: number, y: number) {
  const u = Math.max(0, Math.min(255, x - 0.5)), v = Math.max(0, Math.min(255, y - 0.5)), c = Math.min(254, Math.floor(u)), r = Math.min(254, Math.floor(v)), a = u - c, b = v - r, i = r * SIZE + c;
  return (h[i] * (1 - a) + h[i + 1] * a) * (1 - b) + (h[i + SIZE] * (1 - a) + h[i + SIZE + 1] * a) * b;
}

async function image(z: number, x: number, y: number): Promise<ImageBitmap> {
  const h = source(z, x, y, ELEVATION_LEVEL), k = source(z, x, y, COVER_LEVEL), t = textures!;
  const locate = blockGrid(z, x, y), at = new Float64Array(2);
  const [elevations, covers, cells] = await Promise.all([elevation(h.key), landCover(k.key), cellsIn(z, locate)]);
  const data = new ImageData(SIZE, SIZE), out = new Uint32Array(data.data.buffer);
  const midLat = latOf(z, y + 0.5);
  const metres = 40075017 / 2 ** z / SIZE * Math.cos(midLat * Math.PI / 180), textured = metres < 0.75;
  // pixels per block side decide how fine the texture is drawn, so that it does not flicker
  const detail = Math.max(1, Math.min(16, 2 ** Math.round(Math.log2(1 / metres))));

  // top views of the converted worlds in this tile
  const views = new Map<Cell, Uint32Array>(), present = new Set<Cell>();
  if (z > MIDDLE_LEVEL && !cells.empty) for (let r = 0; r < SIZE; r += 4) for (let c = 0; c < SIZE; c += 4) if (locate((c + 0.5) / SIZE, (r + 0.5) / SIZE, at)) {
    const cell = cells.at(at[0], at[1]);
    if (cell) present.add(cell);
  }
  await Promise.all([...present].map(async c => views.set(c, await topView(c.map!))));
  /** Colour of the builds at a block, or 0. */
  const built = (bx: number, bz: number) => {
    const cell = cells.at(bx, bz);
    if (!cell) return 0;
    if (z > MIDDLE_LEVEL) return views.get(cell)?.[Math.floor((bz - cell.z) / 8) * MAP + Math.floor((bx - cell.x) / 8)] ?? 0;
    // a cell that is partly built shows as that many of its pixels
    if (!cell.view) return noise(Math.floor(bx / metres), Math.floor(bz / metres)) < cell.filled! ? cell.color! : 0;
    const i = (Math.floor((bz - cell.z) / 256) * VIEW + Math.floor((bx - cell.x) / 256)) * 3;
    const color = cell.view[i + 2] << 16 | cell.view[i + 1] << 8 | cell.view[i];
    return color && (0xFF000000 | color);
  };

  const heightAt = (px: number, py: number) => sample(elevations, h.left + px * h.scale, h.top + py * h.scale);
  // block directions on the tile, in pixels per block, to look up the height of neighbouring blocks
  let ux = 0, uy = 0, vx = 0, vy = 0;
  if (textured && locate(0.5, 0.5, at)) {
    const x0 = at[0], z0 = at[1];
    locate(0.5 + 1 / 16, 0.5, at);
    const ax = (at[0] - x0) / 16, az = (at[1] - z0) / 16;
    locate(0.5, 0.5 + 1 / 16, at);
    const bx = (at[0] - x0) / 16, bz = (at[1] - z0) / 16, d = ax * bz - bx * az;
    ux = bz / d;
    uy = -az / d;
    vx = -bx / d;
    vy = ax / d;
  }

  for (let r = 0; r < SIZE; r++) {
    const lat = latOf(z, y + (r + 0.5) / SIZE);
    for (let c = 0; c < SIZE; c++) {
      const i = r * SIZE + c, known = locate((c + 0.5) / SIZE, (r + 0.5) / SIZE, at);
      const wx = known ? at[0] : (x * SIZE + c) * metres, wz = known ? at[1] : (y * SIZE + r) * metres;
      if (known && !cells.empty) {
        const color = built(wx, wz);
        if (color) {
          out[i] = color;
          continue;
        }
      }
      const bx = Math.floor(wx), bz = Math.floor(wz), fx = wx - bx, fz = wz - bz;
      // centre of this pixel's block, so that a whole block gets one look
      const cx = textured ? c + 0.5 + (0.5 - fx) * ux + (0.5 - fz) * vx : c + 0.5, cy = textured ? r + 0.5 + (0.5 - fx) * uy + (0.5 - fz) * vy : r + 0.5;
      // rough up the straight 10 m edges of the land cover
      const jitter = 0.9 * (SIZE / 2 ** Math.max(8, 8 + z - COVER_LEVEL) / k.scale / SIZE);
      const kx = Math.floor(k.left + cx * k.scale + (smooth(bx / 4, bz / 4) - 0.5) * jitter), ky = Math.floor(k.top + cy * k.scale + (smooth(bz / 4 + 99, bx / 4) - 0.5) * jitter);
      const cover = covers[Math.max(0, Math.min(255, ky)) * SIZE + Math.max(0, Math.min(255, kx))];
      const height = heightAt(cx, cy), span = Math.max(1, 1 / h.scale) , reach = metres * span;
      const east = heightAt(cx + span, cy) - height, south = heightAt(cx, cy + span) - height;
      const wet = cover === WATER || cover === 0 && height <= 0;
      // far away, one pixel covers many blocks: use the scale of the picture for the patterns
      const s = Math.max(1, metres / 2), b = choose(cover, heatAt(lat, height), lat, height, wet || metres > 200 ? 0 : Math.hypot(east, south) / reach, Math.floor(bx / s), Math.floor(bz / s), metres > 12);
      let light = 1;
      let color: number;
      if (textured) {
        const q = 16 / detail, tx = Math.floor(fx * detail) * q + (q >> 1), tz = Math.floor(fz * detail) * q + (q >> 1);
        color = detail < 3 ? t.average[b.texture] : t.atlas[(Math.floor(b.texture / t.columns) * 16 + tz) * t.width + b.texture % t.columns * 16 + tx];
        if (!wet) {
          // Minecraft darkens the foot of a step; this shows where the ground goes up one block
          const level = Math.floor(height), near = 0.3;
          const higher = (dx: number, dz: number) => Math.floor(heightAt(cx + dx * ux + dz * vx, cy + dx * uy + dz * vy)) > level;
          if (fx < near && higher(-1, 0)) light *= 0.65 + fx / near * 0.35;
          if (fx > 1 - near && higher(1, 0)) light *= 0.65 + (1 - fx) / near * 0.35;
          if (fz < near && higher(0, -1)) light *= 0.65 + fz / near * 0.35;
          if (fz > 1 - near && higher(0, 1)) light *= 0.65 + (1 - fz) / near * 0.35;
        }
      } else {
        color = t.average[b.texture];
        light = 0.94 + noise(bx, bz) * 0.12;
      }
      // hills are lit from the north-west, stronger from far away so that mountains stand out
      if (!wet) light *= Math.max(0.55, Math.min(1.25, 1 + (east + south) / reach * (metres > 200 ? 3 : 0.8)));
      const red = Math.min(255, (color & 255) * (b.tint >> 16 & 255) / 255 * light), green = Math.min(255, (color >> 8 & 255) * (b.tint >> 8 & 255) / 255 * light), blue = Math.min(255, (color >> 16 & 255) * (b.tint & 255) / 255 * light);
      out[i] = 0xFF000000 | blue << 16 | green << 8 | red;
    }
  }
  // WebGL cannot flip this kind of image while uploading it, so it is stored bottom-up as Cesium expects
  return createImageBitmap(data, {imageOrientation: 'flipY'});
}

self.onmessage = async ({data: q}: MessageEvent<Request>) => {
  const reply = (r: Reply, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(r, transfer);
  try {
    if (q.kind === 'setup') {
      await setup(q.setup);
      reply({id: q.id, result: null});
    } else {
      const result = q.kind === 'image' ? await image(q.z, q.x, q.y) : await heights(q.z, q.x, q.y, q.samples);
      reply({id: q.id, result}, [result instanceof Float32Array ? result.buffer : result]);
    }
  } catch (error) {
    reply({id: q.id, error: String(error)});
  }
};
