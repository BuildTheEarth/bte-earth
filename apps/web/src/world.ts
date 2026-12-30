import {BoundingSphere, Cartesian3, Cartographic, Intersect, Math as CesiumMath, type Scene} from 'cesium';
import './node-buffer';
import {BTE_PROJECTION} from 'bte-projection';
import {BlockLook, coverGlobe, GpuTile, Item, type Clip} from './blocks';
import {seconds} from './controls';
import {frameOf, inverse} from './frame';
import type {Style} from './generated';
import {pool} from './jobs';
import {PHONE} from './quality';

export interface Manifest {
  version: number;
  textures: {uri: string; columns: number; rows: number; names: string};
  /** Address of a file with one colour for every cell on the planet. */
  overview: string;
  groups: Group[];
}

/** Up to 32 x 32 cells that are listed in one file. */
export interface Group {
  uri: string;
  center: [number, number];
  /** Kilometres from the center to the farthest cell. */
  radius: number;
  /** The group from above, for the view from far away. */
  far?: string;
}

/** A cell as its group lists it. */
interface Listed {
  id: string;
  uri: string;
  /** Address of its picture from above. */
  map: string;
  center: [number, number];
  origin: [number, number];
  top: string;
  heights: [number, number];
  frame: number[];
  footprint: string;
}

/** Cells per side of a tile, blocks per side of a cell, and the coarsest level, where one tile fills a cell. */
const TILE = 128, CELL = 4096, TOP = 5;
/** Blocks are drawn up to this many metres away, and not at all from higher up than the ceiling. Beyond that, builds are only part of the picture on the ground. */
const RANGE = 12_000, CEILING = 10_000;
/** From high up they are drawn farther away, so that they fill the whole screen until all of them go at once. */
const rangeAt = (height: number) => RANGE * (1 + 0.35 * smooth((height - 4000) / 4000));
/** What was loaded stays until it is this much farther away, so that small moves do not load it again. */
const KEEP = 1.15;
/** Heads get their own picture when the camera comes this close to the square they are in, in metres. From further away they are a few pixels. */
const HEADS = PHONE ? 50 : 90;
/** A change of detail: blocks take the shape of coarser ones (only when those replace them), dissolve, and grow into their own shape. */
const SHRINK_MS = 250, DISSOLVE_MS = 250, GROW_MS = 400;
const smooth = (t: number) => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
const CACHE_BYTES = (PHONE ? 128 : 640) << 20;
/** What one frame may send to the graphics card, so that the map stays smooth while it loads. */
const UPLOAD_BYTES = (PHONE ? 2 : 6) << 20;

/** A square at one level of detail. */
interface Node {
  cell: Cell;
  level: number;
  /** Position in the cell, in tiles of this level. */
  x: number;
  z: number;
  /** Changes with the content. */
  name: string;
  /** What is shown; it may be from an older version, until the new one has arrived. */
  gpu?: GpuTile;
  shownName?: string;
  /** Lowest and highest point in blocks, if known. */
  lo?: number;
  hi?: number;
  /** Nothing more to see at finer levels. */
  final?: boolean;
  empty?: boolean;
  children?: Node[];
  loading?: boolean;
  /** Not before this time again, after something went wrong. */
  retry: number;
  used: number;
  sphere?: BoundingSphere;
  sphereFor?: string;
}

interface Cell {
  id: string;
  kind: 'build' | 'ground';
  /** Block position of the corner. */
  x: number;
  z: number;
  frame: number[];
  toLocal: ReturnType<typeof inverse>;
  center: Cartesian3;
  root: Node;
  /** Builds: the list of all tiles, and the version of it that is in use. */
  uri: string;
  listedUri?: string;
  tiles?: Map<string, [string, number, number]>;
  /** Ground: where the builds are, as text to compare, and how often that changed. */
  holes: string;
  version: number;
}

interface Wanted {node: Node; priority: number}
/** A tile to draw, or the part of it that fills in for something that is still missing. */
interface Choice {
  tile: GpuTile;
  clip?: [number, number, number, number];
  key: string;
  /** The square that it covers. */
  on: Node;
}
interface Drawn {item: Item; on: Node}
/** A square whose blocks are being replaced. Others can change at the same time, but it only changes again after this. */
interface Change {arriving: Drawn[]; leaving: Drawn[]; start: number; shrinks: boolean; end: number}

const squareKey = (cell: Cell, level: number, x: number, z: number) => `${cell.id}/${level}/${x}/${z}`;
const keyOf = (n: Node) => squareKey(n.cell, n.level, n.x, n.z);
/** Keys of a square and all larger ones around it. */
function* around(n: Node) {
  for (let up = 0; n.level + up <= TOP; up++) yield squareKey(n.cell, n.level + up, n.x >> up, n.z >> up);
}
const overlap = (a: Node, b: Node) => {
  const [small, large] = a.level < b.level ? [a, b] : [b, a], up = large.level - small.level;
  return small.x >> up === large.x && small.z >> up === large.z;
};

let ids = 0;
const tileIds = new WeakMap<GpuTile, number>();
const idOf = (t: GpuTile) => tileIds.get(t) ?? (tileIds.set(t, ++ids), ids);

/**
 * The base layer: every converted Minecraft chunk near the camera, and the ground around them.
 * Each place goes straight to the detail it needs, nearest first; until that is there, whatever is already known is shown.
 * Cesium treats it like one of its own 3D models.
 */
export class MinecraftWorld {
  readonly cells = new Map<string, Cell>();
  private manifest?: Manifest;
  private readonly groups = new Map<string, Promise<Listed[]>>();
  private readonly look = new BlockLook();
  private texturesUri = '';
  private listing = 0;
  private running?: Promise<void>;
  private again = false;
  private readonly items = new Map<string, Drawn>();
  /** By the key of the square. */
  private readonly changes = new Map<string, Change>();
  private roads = false;
  private style: Style = 'paper';
  private painted = 0; // time of the last frame with roads
  private readonly calm = !seconds(1);
  private readonly uploads: {node: Node; tile: GpuTile; name: string}[] = [];
  private readonly gone: GpuTile[] = [];
  private bytes = 0;
  private missing = 0;
  private wanted: Wanted[] = [];
  private clock = 0;
  private scanned?: Cartesian3;
  private seen: {position: Cartesian3; direction: Cartesian3; detail: number} | undefined;
  private dirty = true;
  private selected = 0;

  /** Allowed size of a block on the screen in pixels, before it is split into smaller ones. */
  detail = 4;

  // what Cesium wants to know about something one can stand on
  readonly isCesium3DTileset = true;
  readonly enableCollision = true;
  readonly id = 'world';
  show = true;

  constructor(private readonly scene: Scene) {
    scene.primitives.add(this);
  }

  isDestroyed() { return false; }
  destroy() {}
  updateHeight() { return () => {}; }

  /** Paints roads on the ground, or takes them off. */
  showRoads(show: boolean) {
    this.roads = show;
    this.dirty = true;
  }

  /** Changes the look of the ground between the builds. */
  setStyle(style: Style) {
    if (style === this.style) return;
    this.style = style;
    for (const cell of this.cells.values()) if (cell.kind === 'ground') this.remake(cell);
  }

  /** Has a square of ground made again. What is on the screen stays there meanwhile. */
  private remake(cell: Cell) {
    cell.version++;
    const renew = (n: Node) => {
      this.rename(n, `v${cell.version}`);
      n.final = false;
      n.children?.forEach(renew);
    };
    renew(cell.root);
    this.dirty = true;
  }

  /** Has the roads on a tile drawn. */
  private async pave(tile: GpuTile, priority: number) {
    if (tile.roads || !tile.square) return;
    tile.roads = 'waiting';
    const {x, z, level, build} = tile.square, tops = build ? tile.tops.buffer.slice(0) as ArrayBuffer : undefined;
    try {
      const picture = await pool.run({kind: 'roads', x, z, level, size: PHONE ? 256 : 512, tops, unit: tile.mesh.unit}, x >> 12, z >> 12, priority);
      if (tile.roads !== 'waiting') picture?.close(); // no longer needed
      else tile.roads = picture ? {picture, since: 0} : 'none';
    } catch (error) {
      console.error(error);
      setTimeout(() => tile.roads = tile.roads === 'waiting' ? undefined : tile.roads, 5000);
    }
  }

  /** Loads the pictures on the heads in a tile. */
  private async portray(node: Node, tile: GpuTile, distance: number) {
    tile.pictures = 'waiting';
    try {
      const data = await pool.run({kind: 'heads', url: `/api/heads/${tile.name}`}, node.cell.x >> 12, node.cell.z >> 12, 1000 + distance);
      if (tile.pictures === 'waiting') tile.pictures = {data};
    } catch (error) {
      console.error(error);
      setTimeout(() => tile.pictures = tile.pictures === 'waiting' ? undefined : tile.pictures, 30_000);
    }
  }

  setDetail(pixels: number) {
    this.detail = pixels;
    this.dirty = true;
  }

  /** How many files are still being loaded for the current view. */
  waiting(): number {
    return this.listing + this.missing + this.uploads.length;
  }

  /** What is drawn at the moment, for the checks. */
  stats() {
    const tiles = [...this.items.values()].map(i => i.item.tile);
    return {tiles: tiles.length, faces: tiles.reduce((n, t) => n + t.mesh.rectCounts.reduce((a, b) => a + b, 0) + t.mesh.quadCounts.reduce((a, b) => a + b, 0), 0),
      cells: this.cells.size, megabytes: this.bytes / 1e6, missing: this.missing, finest: Math.min(...tiles.map(t => t.mesh.cell))};
  }

  /** Metres from the camera to a place on the ground. */
  distance([lon, lat]: [number, number]): number {
    return Cartesian3.distance(this.scene.camera.positionWC, Cartesian3.fromDegrees(lon, lat));
  }

  /** Looks for changes, then loads what is new near the camera. */
  async refresh(): Promise<Manifest> {
    const response = await fetch('/tiles/manifest.json');
    if (!response.ok) throw new Error(`World manifest: ${response.status}`);
    const manifest: Manifest = await response.json(), before = this.manifest;
    const {uri, columns, names} = manifest.textures, jobs: Promise<unknown>[] = [];
    if (uri !== this.texturesUri) jobs.push(this.look.load(`/tiles/${uri}`, columns).then(() => {
      this.texturesUri = uri;
      this.dirty = true;
    }));
    if (!before || before.overview !== manifest.overview || before.textures.uri !== uri || JSON.stringify(before.groups) !== JSON.stringify(manifest.groups))
      jobs.push(pool.setup({textures: uri, names, columns, overview: manifest.overview, groups: manifest.groups.map(({uri, far}) => ({uri, far}))}));
    // changed ground may only be made after the threads know what changed
    if (before) await Promise.all(jobs);
    this.manifest = manifest;
    this.scanned = undefined;
    await Promise.all([this.move(), ...jobs]);
    return manifest;
  }

  /** Finds the cells near the camera and forgets those far away. Call it whenever the camera moved. */
  move(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    return this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.find();
        } while (this.again);
      } finally {
        this.running = undefined;
      }
    })();
  }

  private group(uri: string): Promise<Listed[]> {
    let cells = this.groups.get(uri);
    if (!cells) {
      this.listing++;
      cells = fetch(`/tiles/${uri}`).then(async r => {
        if (!r.ok) throw new Error(`${uri}: ${r.status}`);
        return (await r.json()).cells as Listed[];
      }).finally(() => this.listing--);
      cells.catch(() => this.groups.delete(uri));
      this.groups.set(uri, cells);
    }
    return cells;
  }

  private make(id: string, kind: Cell['kind'], x: number, z: number, frame: number[], name: string): Cell {
    const cell = {id, kind, x, z, frame, toLocal: inverse(frame), uri: '', holes: '', version: 0} as unknown as Cell;
    cell.root = {cell, level: TOP, x: 0, z: 0, name, retry: 0, used: 0};
    cell.center = this.point(frame, CELL / 2, 0, CELL / 2);
    this.cells.set(id, cell);
    this.dirty = true;
    return cell;
  }

  private point(f: number[], x: number, y: number, z: number): Cartesian3 {
    const at = (i: number) => f[i] + f[3 + i] * x + f[6 + i] * y + f[9 + i] * z + f[12 + i] * x * z;
    return new Cartesian3(at(0), at(1), at(2));
  }

  private forget(cell: Cell) {
    this.cells.delete(cell.id);
    this.dropAll(cell.root);
    this.dirty = true;
  }

  private dropAll(node: Node) {
    if (node.gpu) this.gone.push(node.gpu);
    node.gpu = undefined;
    node.name = '';
    node.children?.forEach(c => this.dropAll(c));
  }

  /** Gives a square new content. What is on the screen stays there until the new version has arrived. */
  private rename(node: Node, name: string) {
    if (node.name === name) return;
    node.name = name;
    if (node.gpu && !node.gpu.users) {
      this.gone.push(node.gpu);
      node.gpu = node.shownName = undefined;
    }
  }

  private async find() {
    const camera = this.scene.camera.positionWC.clone(), at = Cartographic.fromCartesian(camera), range = rangeAt(at.height);
    if (this.scanned && Cartesian3.distance(camera, this.scanned) < 500) return;
    const near = (this.manifest?.groups ?? []).filter(g => at.height < CEILING * KEEP && this.distance(g.center) < range * KEEP + g.radius * 1000);
    // the ground does not wait for the lists of builds, unless there are some here
    const answers = await Promise.allSettled(near.map(g => this.group(g.uri))), listed = answers.flatMap(a => a.status === 'fulfilled' ? a.value : []);
    for (const uri of this.groups.keys()) if (!near.some(g => g.uri === uri)) this.groups.delete(uri);

    const builds = new Map(listed.map(c => [c.id, c]));
    for (const [id, cell] of this.cells) if (cell.kind === 'build' && !builds.has(id) && answers.every(a => a.status === 'fulfilled') || at.height > CEILING * KEEP || Cartesian3.distance(camera, cell.center) > range * KEEP) this.forget(cell);
    for (const c of listed) {
      let cell = this.cells.get(c.id);
      if (!cell) {
        if (at.height > CEILING || Cartesian3.distance(camera, this.point(c.frame, CELL / 2, 0, CELL / 2)) > range) continue;
        cell = this.make(c.id, 'build', c.origin[0], c.origin[1], c.frame, c.top);
      }
      cell.uri = c.uri;
      [cell.root.lo, cell.root.hi] = c.heights;
      if (cell.root.name !== c.top) {
        this.rename(cell.root, c.top);
        this.dirty = true;
      }
    }

    // squares of ground around the camera
    const lat = CesiumMath.toDegrees(at.latitude), lon = CesiumMath.toDegrees(at.longitude);
    const reach = at.height > CEILING ? 0 : Math.sqrt(Math.max(0, range ** 2 - Math.max(0, at.height - 1000) ** 2)), wanted = new Set<string>();
    if (reach) for (let north = -reach; north <= reach; north += 1500) for (let east = -reach; east <= reach; east += 1500) {
      if (north ** 2 + east ** 2 > reach ** 2 || Math.abs(lat) > 84) continue;
      try {
        const p = BTE_PROJECTION.fromGeo({lon: (lon + east / 111_320 / Math.cos(at.latitude) + 540) % 360 - 180, lat: lat + north / 111_320});
        wanted.add(`${Math.floor(p.x / CELL)},${Math.floor(p.y / CELL)}`);
      } catch {
        // the projection has a cut here
      }
    }
    for (const key of wanted) {
      const [cx, cz] = key.split(',').map(Number), id = `ground ${key}`, x = cx * CELL, z = cz * CELL;
      const holes = listed.filter(c => Math.abs(c.origin[0] - x) < CELL + 100 && Math.abs(c.origin[1] - z) < CELL + 100).map(c => `${c.origin} ${c.footprint} ${c.map}`).sort().join('\n');
      let cell = this.cells.get(id);
      if (!cell) {
        const frame = frameOf(x, 0, z, CELL, 1, 1);
        // by the same measure as for forgetting it, or it would come and go with every look around
        if (!frame || Cartesian3.distance(camera, this.point(frame, CELL / 2, 0, CELL / 2)) > range * KEEP) continue;
        cell = this.make(id, 'ground', x, z, frame, 'v0');
        cell.holes = holes;
      } else if (cell.holes !== holes) {
        const same = await this.sameShape(cell.holes, holes);
        cell.holes = holes;
        if (same) continue;
        this.remake(cell);
      }
    }
    this.scanned = camera;
    const failed = answers.find(a => a.status === 'rejected');
    if (failed) {
      this.scanned = undefined;
      throw (failed as PromiseRejectedResult).reason;
    }
  }

  /** Whether builds still end at the same places. They change all the time, and the ground around them seldom has to. */
  private async sameShape(before: string, now: string): Promise<boolean> {
    const a = before.split('\n').map(l => l.split(' ')), b = now.split('\n').map(l => l.split(' '));
    if (a.length !== b.length || a.some((l, i) => l[0] !== b[i][0] || l[1] !== b[i][1])) return false;
    const outline = (uri: string) => pool.run({kind: 'outline', uri}, 0, 0, 0).catch(() => null);
    for (let i = 0; i < a.length; i++) if (a[i][2] !== b[i][2]) {
      const [old, fresh] = await Promise.all([outline(a[i][2]), outline(b[i][2])]);
      if (old === null || old !== fresh) return false;
    }
    return true;
  }

  // ---------------------------------------------------------------- loading

  /** Loads the list of a cell's tiles, once more detail than the coarsest is needed. */
  private list(cell: Cell) {
    const uri = cell.uri;
    if (cell.listedUri === uri) return;
    cell.listedUri = uri;
    this.listing++;
    fetch(`/tiles/${uri}`).then(async r => {
      if (!r.ok) throw new Error(`${uri}: ${r.status}`);
      const levels: (string | number)[][] = await r.json(), tiles = new Map<string, [string, number, number]>();
      levels.forEach((list, i) => {
        for (let k = 0; k < list.length; k += 5) tiles.set(`${TOP - i},${list[k]},${list[k + 1]}`, [list[k + 2] as string, list[k + 3] as number, list[k + 4] as number]);
      });
      if (cell.uri !== uri) return;
      cell.tiles = tiles;
      this.renew(cell.root);
      this.dirty = true;
    }).catch(error => {
      console.error(error);
      setTimeout(() => {
        if (cell.listedUri !== uri) return;
        cell.listedUri = undefined;
        this.dirty = true;
      }, 3000);
    }).finally(() => this.listing--);
  }

  /** Brings the squares below this one up to date with the cell's list. */
  private renew(node: Node) {
    if (!node.children) return;
    const {tiles} = node.cell, old = node.children;
    node.children = undefined;
    const now = this.childrenOf(node)!;
    for (const o of old) {
      const i = now.findIndex(n => n.x === o.x && n.z === o.z);
      if (i < 0) {
        this.dropAll(o);
        continue;
      }
      const [name, lo, hi] = tiles!.get(`${o.level},${o.x},${o.z}`)!;
      this.rename(o, name);
      Object.assign(o, {lo, hi});
      now[i] = o;
      this.renew(o);
    }
  }

  private childrenOf(node: Node): Node[] | undefined {
    const {cell} = node, level = node.level - 1;
    if (cell.kind === 'build' && cell.listedUri !== cell.uri) this.list(cell);
    if (node.children || !node.level) return node.children;
    if (cell.kind === 'build' && !cell.tiles) return undefined;
    const out: Node[] = [];
    for (let i = 0; i < 4; i++) {
      const x = node.x * 2 + (i & 1), z = node.z * 2 + (i >> 1);
      if (cell.kind === 'ground') out.push({cell, level, x, z, name: node.name, retry: 0, used: 0});
      else {
        const t = cell.tiles!.get(`${level},${x},${z}`);
        if (t) out.push({cell, level, x, z, name: t[0], lo: t[1], hi: t[2], retry: 0, used: 0});
      }
    }
    return node.children = out;
  }

  /** Starts as much of what is wanted as can run now. The rest waits here, where the next view replaces it. */
  private start() {
    this.wanted = this.wanted.filter(({node, priority}) => {
      if (node.loading || !node.name || this.uploads.some(u => u.node === node) || node.shownName === node.name) return false;
      if (!pool.room) return true;
      this.request(node, priority);
      return false;
    });
  }

  private request(node: Node, priority: number) {
    const {cell, name} = node, scale = 2 ** node.level, size = TILE * scale;
    node.loading = true;
    const done = (tile: GpuTile | undefined, lo: number, hi: number, final: boolean) => {
      if (node.name !== name && node.gpu || this.cells.get(cell.id) !== cell || !node.name) return; // changed or forgotten meanwhile
      node.lo = lo;
      node.hi = hi;
      node.final = final;
      if (tile) {
        tile.name = name;
        const add = () => {
          if (waiting) this.uploads.push({node, tile, name});
          waiting = false;
          this.dirty = true;
        };
        let waiting = true;
        tile.square = {x: cell.x + node.x * size, z: cell.z + node.z * size, level: node.level, build: cell.kind === 'build'};
        if (!this.roads) add();
        else {
          // if there is something to look at, it waits a moment for its roads, so that they do not blink
          void this.pave(tile, priority).then(add);
          if (node.gpu || cell.root.gpu) setTimeout(add, 1200);
          else add();
        }
      } else {
        if (node.gpu) this.gone.push(node.gpu);
        node.gpu = undefined;
        node.empty = true;
        node.shownName = name;
      }
    };
    const work = cell.kind === 'build'
      ? pool.run({kind: 'tile', url: `/tiles/tiles/${name.slice(0, 3)}/${name}.tile`}, cell.x >> 12, cell.z >> 12, priority).then(mesh => done(new GpuTile(mesh, mesh.rects, mesh.quads, TILE), node.lo!, node.hi!, false))
      : pool.run({kind: 'ground', x: cell.x + node.x * size, z: cell.z + node.z * size, level: node.level, style: this.style}, cell.x >> 12, cell.z >> 12, priority).then(r => {
        if (!r) done(undefined, 0, 0, true);
        else done(r.mesh ? new GpuTile(r.mesh, r.mesh.rects, r.mesh.quads, TILE) : undefined, r.lo, r.hi, r.flat);
      });
    work.catch(error => {
      console.error(error);
      node.retry = performance.now() + 3000;
      // the list may name files that were replaced since
      if (cell.kind === 'build') void this.refresh().catch(() => {});
    }).finally(() => {
      node.loading = false;
      this.dirty = true;
      this.start(); // without waiting for the next frame
    });
  }

  // ---------------------------------------------------------------- choosing

  private sphereOf(node: Node, lo: number, hi: number): BoundingSphere {
    const key = `${lo},${hi}`;
    if (node.sphere && node.sphereFor === key) return node.sphere;
    const size = TILE * 2 ** node.level, x = node.x * size, z = node.z * size, f = node.cell.frame;
    const center = this.point(f, x + size / 2, (lo + hi) / 2, z + size / 2);
    // the scale of the projection differs a little from place to place
    const radius = Cartesian3.distance(center, this.point(f, x, lo, z)) * 1.1;
    node.sphereFor = key;
    return node.sphere = new BoundingSphere(center, radius);
  }

  /** Works out what to draw and what to load for the current view. */
  private select(frameState: any): {choices: Map<string, Choice>; wanted: Wanted[]} {
    const {camera, canvas} = this.scene, volume = frameState.cullingVolume, choices = new Map<string, Choice>(), wanted: Wanted[] = [], now = performance.now();
    const pixels = canvas.clientHeight / 2 / Math.tan((camera.frustum as any).fovy / 2), time = ++this.clock;
    const ahead = camera.directionWC, steep = smooth((-Cartesian3.dot(ahead, Cartesian3.normalize(camera.positionWC, new Cartesian3())) - 0.6) / 0.3);
    /** How far one block to the east, up and south goes along the line of sight, in blocks. */
    const along = ({frame: f}: Cell) => {
      const size = Math.hypot(f[6], f[7], f[8]); // heights have the real scale everywhere
      return [3, 6, 9].map(i => (f[i] * ahead.x + f[i + 1] * ahead.y + f[i + 2] * ahead.z) / size);
    };
    this.missing = 0;
    const want = (node: Node, priority: number, visible: boolean) => {
      if (visible) this.missing++;
      if (!node.loading && now > node.retry && !this.uploads.some(u => u.node === node)) wanted.push({node, priority});
    };
    /** How far a box is along the line of sight, to its nearest corner. */
    const depthOf = ([a, b, c]: number[], local: number[], x: number, z: number, size: number, lo: number, hi: number) =>
      Math.min(a * (x - local[0]), a * (x + size - local[0])) + Math.min(b * (lo - local[1]), b * (hi - local[1])) + Math.min(c * (z - local[2]), c * (z + size - local[2]));
    /** The nearest that any build in view comes. Seen from above, whatever is about as near gets the detail for that, so that tall roofs do not make sharper patches. */
    let nearest = Infinity;
    const ready = (n: Node) => !!n.gpu || !!n.empty && n.shownName === n.name;

    /** What is known below a square, if that covers all of it. */
    const finer = (node: Node, depth: number): Choice[] | undefined => {
      if (node.gpu) {
        node.used = time;
        return [{tile: node.gpu, key: `${idOf(node.gpu)}`, on: node}];
      }
      if (node.empty) return [];
      if (!depth || !node.children) return undefined;
      const out: Choice[] = [];
      for (const c of node.children) {
        const part = finer(c, depth - 1);
        if (!part) return undefined;
        out.push(...part);
      }
      return out;
    };

    const visit = (node: Node, above: Node | undefined, lo: number, hi: number, local: number[], sight: number[]): Choice[] => {
      const scale = 2 ** node.level, size = TILE * scale, x = node.x * size, z = node.z * size;
      lo = node.lo ?? lo;
      hi = node.hi ?? hi;
      const dx = Math.max(x - local[0], 0, local[0] - x - size), dy = Math.max(lo - local[1], 0, local[1] - hi), dz = Math.max(z - local[2], 0, local[2] - z - size);
      const distance = Math.max(1, Math.hypot(dx, dy, dz)), visible = volume.computeVisibility(this.sphereOf(node, lo, hi)) !== Intersect.OUTSIDE;
      // Things at the edge of the screen are farther away than in the middle, but look just as large. Seen from above, they get the same detail.
      // Not when looking to the side: there, turning around would change the detail of everything.
      let near = distance;
      if (visible && steep) {
        const depth = Math.min(distance, Math.max(distance * 0.7, depthOf(sight, local, x, z, size, lo, hi)));
        near += ((depth < nearest * 1.25 ? Math.min(depth, nearest) : depth) - distance) * steep;
      }
      const large = scale * pixels / near / (visible ? 1 : 2.5) > this.detail * (node.cell.kind === 'ground' ? 1.5 : 1);
      const known = node.gpu ? node : above;
      if (node.level && large && !node.final) {
        const children = this.childrenOf(node);
        if (children) {
          node.used = time;
          const parts = children.map(c => visit(c, known, lo, hi, local, sight)), flat = parts.flat();
          // four quarters of the same coarser tile are one piece
          if (known?.gpu && children.length === 4 && parts.every((p, i) => p.length === 1 && p[0].tile === known.gpu && p[0].clip && this.square(children[i], known).every((v, k) => v === p[0].clip![k])))
            return [this.part(node, known)];
          return flat;
        }
        this.missing++;
      }
      node.used = time;
      if (node.shownName !== node.name) {
        const order = distance * (visible ? 1 : 4);
        want(node, node.level === TOP ? order / 20 : order, visible);
        // something quick to show meanwhile, which also serves the neighbours
        if (above && !node.gpu && above.level - node.level > 0) {
          let middle: Node | undefined;
          const find = (n: Node) => {
            if (n.level === node.level + 2) middle = n;
            else n.children?.filter(c => c.x === node.x >> c.level - node.level && c.z === node.z >> c.level - node.level).forEach(find);
          };
          if (above.level - node.level > 2) find(above);
          if (middle && !ready(middle) && !wanted.some(w => w.node === middle)) want(middle, order / 4, false);
        }
        // the coarsest tile comes first: with it, there is never a hole
        const root = node.cell.root;
        if (node !== root && !ready(root) && !wanted.some(w => w.node === root)) want(root, order / 20, visible);
      }
      if (node.gpu) return [{tile: node.gpu, key: `${idOf(node.gpu)}`, on: node}];
      if (node.empty) return [];
      const below = finer(node, 2);
      if (below) return below;
      return above?.gpu ? [this.part(node, above)] : [];
    };

    const position = camera.positionWC;
    if (steep) for (const cell of this.cells.values()) if (cell.kind === 'build' && volume.computeVisibility(this.sphereOf(cell.root, cell.root.lo!, cell.root.hi!)) !== Intersect.OUTSIDE)
      nearest = Math.min(nearest, Math.max(1, depthOf(along(cell), cell.toLocal(position.x, position.y, position.z), 0, 0, CELL, cell.root.hi!, cell.root.hi!)));
    for (const cell of this.cells.values()) {
      const local = cell.toLocal(position.x, position.y, position.z);
      for (const c of visit(cell.root, undefined, Math.min(0, local[1] - 50), local[1], local, along(cell))) choices.set(c.key, c);
    }
    return {choices, wanted};
  }

  /** Where a square lies in a coarser tile, in cells of that. */
  private square(node: Node, above: Node): [number, number, number, number] {
    const n = 2 ** (above.level - node.level), size = TILE / n, x = (node.x - above.x * n) * size, z = (node.z - above.z * n) * size;
    return [x, z, x + size, z + size];
  }

  private part(node: Node, above: Node): Choice {
    above.used = this.clock;
    if (node === above) return {tile: above.gpu!, key: `${idOf(above.gpu!)}`, on: node};
    const clip = this.square(node, above);
    return {tile: above.gpu!, clip, key: `${idOf(above.gpu!)}:${clip}`, on: node};
  }

  // ---------------------------------------------------------------- drawing

  /** Called by Cesium for every frame. */
  update(frameState: any) {
    if (!frameState.passes.render || !this.show || !this.look.prepare(frameState.context)) return;
    this.look.thin = 1 / (16_000 + 4 * Math.max(0, this.scene.camera.positionCartographic.height));
    const {context} = frameState, now = performance.now(), {positionWC: position, directionWC: direction} = this.scene.camera;

    for (let sent = 0; this.uploads.length && sent < UPLOAD_BYTES;) {
      const {node, tile, name} = this.uploads.shift()!;
      if (this.cells.get(node.cell.id) !== node.cell || !node.name) continue;
      tile.upload(context);
      tile.uploadRoads(context, -Infinity);
      sent += tile.bytes;
      this.bytes += tile.bytes;
      if (node.gpu) this.gone.push(node.gpu);
      Object.assign(node, {gpu: tile, shownName: name, empty: false});
      this.dirty = true;
    }

    for (const [key, change] of this.changes) if (now >= change.end) {
      for (const {item} of change.leaving) item.release();
      for (const {item} of change.arriving) {
        item.fade.y = 0;
        item.grow.x = item.grow.y = item.grow.z = 1; // the last frame before this may have been long ago, with blocks only halfway
      }
      this.changes.delete(key);
      this.dirty = true; // it may have to change again
    }
    {
      const {seen} = this, moved = !seen || seen.detail !== this.detail || !Cartesian3.equals(position, seen.position) || !Cartesian3.equals(direction, seen.direction);
      if (this.dirty || moved || now - this.selected > 1000) {
        this.dirty = false;
        this.selected = now;
        this.seen = {position: position.clone(), direction: direction.clone(), detail: this.detail};
        const {choices, wanted} = this.select(frameState);
        this.exchange(choices, now);
        this.wanted = wanted.sort((a, b) => a.priority - b.priority);
        this.start();
        this.clean();
      }
    }

    for (const {arriving, leaving, start, shrinks} of this.changes.values()) {
      const time = now - start, dissolve = time - (shrinks ? SHRINK_MS * 0.8 : 0), shown = smooth(dissolve / DISSOLVE_MS);
      for (const {item} of leaving) {
        item.fade.x = shown;
        if (item.grow.x > 1) item.grow.z = 1 - smooth(time / SHRINK_MS);
      }
      for (const {item} of arriving) {
        item.fade.x = shown;
        if (item.grow.x > 1) item.grow.z = smooth((dissolve - DISSOLVE_MS * 0.6) / GROW_MS);
      }
    }
    // roads fade in and out; tiles that were there before get theirs now
    this.look.roads = Math.max(0, Math.min(1, this.look.roads + (this.roads ? 1 : -1) * (now - this.painted) / 250));
    this.painted = now;
    let sent = 0;
    if (this.roads) for (const {item: {tile}} of this.items.values()) {
      if (!tile.roads) void this.pave(tile, 1000 * tile.mesh.cell);
      else if (sent < UPLOAD_BYTES) {
        const bytes = tile.uploadRoads(context, now);
        sent += bytes;
        this.bytes += bytes;
      }
    }
    for (const {item: {tile}, on} of this.items.values()) if (tile.headCount) {
      if (!tile.pictures) {
        const {size, mesh: {lo, hi}} = tile, [x, y, z] = tile.toLocal(position.x, position.y, position.z);
        const distance = Math.hypot(Math.max(-x, 0, x - size), Math.max(lo - y, 0, y - hi), Math.max(-z, 0, z - size));
        if (distance < HEADS) void this.portray(on, tile, distance);
      } else if (sent < UPLOAD_BYTES) {
        const bytes = tile.uploadPictures(context);
        sent += bytes;
        this.bytes += bytes;
      }
    }
    if (this.items.size) frameState.commandList.push(coverGlobe);
    const draw = ({item}: Drawn) => {
      const p = item.tile.toLocal(position.x, position.y, position.z);
      item.draw(frameState, this.look, new Cartesian3(p[0], p[1], p[2]));
    };
    this.items.forEach(draw);
    for (const {leaving} of this.changes.values()) leaving.forEach(draw);
  }

  /** Starts to replace what is drawn by what was chosen, square by square. */
  private exchange(choices: Map<string, Choice>, now: number) {
    const arriving = [...choices.values()].filter(c => !this.items.has(c.key)), leaving = [...this.items].filter(([key]) => !choices.has(key));
    if (!arriving.length && !leaving.length) return;
    // squares inside each other change together, as the largest of them
    const squares = new Set([...arriving, ...leaving.map(([, d]) => d)].map(d => keyOf(d.on)));
    const largest = (n: Node) => {
      let best = '';
      for (const key of around(n)) if (squares.has(key)) best = key;
      return best;
    };
    const groups = new Map<string, {arriving: Choice[]; leaving: [string, Drawn][]; busy: boolean}>();
    const group = (n: Node) => {
      const key = largest(n);
      let g = groups.get(key);
      if (!g) groups.set(key, g = {arriving: [], leaving: [], busy: false});
      if (!g.busy) for (const k of around(n)) if (this.changes.has(k)) g.busy = true;
      return g;
    };
    for (const c of arriving) group(c.on).arriving.push(c);
    for (const l of leaving) group(l[1].on).leaving.push(l);
    // a smaller square inside may still be changing
    for (const change of this.changes.values()) for (const {on} of [...change.arriving, ...change.leaving]) for (const k of around(on)) {
      const g = groups.get(k);
      if (g) g.busy = true;
    }

    for (const [key, g] of groups) {
      if (g.busy) continue;
      const change: Change = {arriving: [], leaving: g.leaving.map(([, d]) => d), start: now, shrinks: false, end: 0};
      for (const [k] of g.leaving) this.items.delete(k);
      let grows = false;
      /** How much coarser the blocks on the other side of the change are. */
      const coarser = (d: Drawn, others: Drawn[]) => {
        const mesh = d.item.tile.mesh;
        let wide = 1, high = 1;
        if (!this.calm) for (const o of others) if (o.item.tile.mesh.cell > mesh.cell * wide && overlap(d.on, o.on)) {
          wide = o.item.tile.mesh.cell / mesh.cell;
          high = Math.max(1, o.item.tile.mesh.unit / mesh.unit);
        }
        d.item.grow.x = wide;
        d.item.grow.y = high;
        return wide > 1;
      };
      for (const c of g.arriving) {
        const drawn = {item: new Item(c.tile, c.clip as Clip | undefined), on: c.on};
        drawn.item.fade.y = 1;
        change.arriving.push(drawn);
        this.items.set(c.key, drawn);
        if (coarser(drawn, change.leaving)) grows = true;
      }
      for (const d of change.leaving) {
        d.item.fade.y = -1;
        if (coarser(d, change.arriving)) change.shrinks = true;
      }
      change.end = now + (change.shrinks ? SHRINK_MS * 0.8 : 0) + (grows ? DISSOLVE_MS * 0.6 + GROW_MS : DISSOLVE_MS);
      this.changes.set(key, change);
    }
  }

  /** Frees the memory of what has not been needed for the longest time. */
  private clean() {
    for (let i = this.gone.length; i--;) if (!this.gone[i].users) {
      this.bytes -= this.gone[i].bytes;
      this.gone[i].destroy();
      this.gone.splice(i, 1);
    }
    if (this.bytes < CACHE_BYTES) return;
    const old: Node[] = [], collect = (n: Node) => {
      if (n.gpu && !n.gpu.users && n.level < TOP && n.used < this.clock - 1) old.push(n);
      n.children?.forEach(collect);
    };
    for (const cell of this.cells.values()) collect(cell.root);
    old.sort((a, b) => a.used - b.used);
    for (const n of old) {
      if (this.bytes < CACHE_BYTES * 0.8) break;
      this.bytes -= n.gpu!.bytes;
      n.gpu!.destroy();
      n.gpu = n.shownName = undefined;
    }
  }

  /** The finest loaded tile of every cell at a place, and where in it that is. */
  private *tilesAt(place: Cartographic): Generator<{cell: Cell; tile: GpuTile; u: number; v: number}> {
    let p: {x: number; y: number};
    try {
      p = BTE_PROJECTION.fromGeo({lon: CesiumMath.toDegrees(place.longitude), lat: CesiumMath.toDegrees(place.latitude)});
    } catch {
      return;
    }
    for (const cell of this.cells.values()) {
      const x = p.x - cell.x, z = p.y - cell.z;
      if (x < 0 || z < 0 || x >= CELL || z >= CELL) continue;
      let node: Node | undefined = cell.root, finest: Node | undefined;
      while (node) {
        if (node.gpu) finest = node;
        const size: number = TILE * 2 ** (node.level - 1);
        node = node.children?.find(c => c.x === Math.floor(x / size) && c.z === Math.floor(z / size));
      }
      if (!finest?.gpu) continue;
      const scale = 2 ** finest.level;
      yield {cell, tile: finest.gpu, u: x / scale - finest.x * TILE, v: z / scale - finest.z * TILE};
    }
  }

  /** Height in metres of the highest block at a place, if something is loaded there. */
  getHeight(place: Cartographic): number | undefined {
    let best: number | undefined;
    for (const {tile, u, v} of this.tilesAt(place)) {
      const top = tile.topAt(u, v);
      if (top === undefined) continue;
      const height = Cartographic.fromCartesian(tile.position(u, top, v)).height;
      if (best === undefined || height > best) best = height;
    }
    return best;
  }

  /**
   * Whether a point is inside the ground, a wall or water.
   * @return the height in metres where that ends above it, null in the air, or undefined if nothing is loaded there
   */
  solidAt(place: Cartographic): number | null | undefined {
    const at = Cartographic.toCartesian(place);
    let answer: number | null | undefined, fromBuild = false;
    for (const {cell, tile, u, v} of this.tilesAt(place)) {
      const build = cell.kind === 'build';
      if (fromBuild && !build) continue; // somebody may have dug there
      const end = tile.solidAt(u, tile.toLocal(at.x, at.y, at.z)[1], v);
      if (end === undefined) continue;
      const height = end === null ? null : Cartographic.fromCartesian(tile.position(u, end, v)).height;
      if (build && !fromBuild) answer = height;
      else if (height !== null) answer = Math.max(answer ?? -Infinity, height);
      else answer ??= null;
      fromBuild ||= build;
    }
    return answer;
  }
}
