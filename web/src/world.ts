import {BoundingSphere, Cartesian3, Cartographic, Intersect, Math as CesiumMath, type Scene} from 'cesium';
import './node-buffer';
import {BTE_PROJECTION} from 'bte-projection';
import {BlockLook, coverGlobe, GpuTile, Item, type Clip} from './blocks';
import {frameOf, inverse} from './frame';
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
}

/** A cell as its group lists it. */
interface Listed {
  id: string;
  uri: string;
  center: [number, number];
  origin: [number, number];
  top: string;
  heights: [number, number];
  frame: number[];
  footprint: string;
}

/** Cells per side of a tile, blocks per side of a cell, and the coarsest level, where one tile fills a cell. */
const TILE = 128, CELL = 4096, TOP = 5;
/** Blocks are drawn up to this many metres away. Beyond that, builds are only part of the picture on the ground. */
const RANGE = 12_000;
/** What was loaded stays until it is this much farther away, so that small moves do not load it again. */
const KEEP = 1.15;
const FADE_MS = 220;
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
interface Choice {tile: GpuTile; clip?: [number, number, number, number]; key: string}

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
  private items = new Map<string, Item>();
  private leaving: Item[] = [];
  private fading = false;
  private fadeStart = 0;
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
    const tiles = [...this.items.values()].map(i => i.tile);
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
      jobs.push(pool.setup({textures: uri, names, columns, overview: manifest.overview, groups: manifest.groups.map(g => g.uri)}));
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
    const camera = this.scene.camera.positionWC.clone();
    if (this.scanned && Cartesian3.distance(camera, this.scanned) < 500) return;
    const near = (this.manifest?.groups ?? []).filter(g => this.distance(g.center) < RANGE * KEEP + g.radius * 1000);
    // the ground does not wait for the lists of builds, unless there are some here
    const answers = await Promise.allSettled(near.map(g => this.group(g.uri))), listed = answers.flatMap(a => a.status === 'fulfilled' ? a.value : []);
    for (const uri of this.groups.keys()) if (!near.some(g => g.uri === uri)) this.groups.delete(uri);

    const builds = new Map(listed.map(c => [c.id, c]));
    for (const [id, cell] of this.cells) if (cell.kind === 'build' && !builds.has(id) && answers.every(a => a.status === 'fulfilled') || Cartesian3.distance(camera, cell.center) > RANGE * KEEP) this.forget(cell);
    for (const c of listed) {
      let cell = this.cells.get(c.id);
      if (!cell) {
        if (Cartesian3.distance(camera, this.point(c.frame, CELL / 2, 0, CELL / 2)) > RANGE) continue;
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
    const at = Cartographic.fromCartesian(camera), lat = CesiumMath.toDegrees(at.latitude), lon = CesiumMath.toDegrees(at.longitude);
    const reach = Math.sqrt(Math.max(0, RANGE ** 2 - Math.max(0, at.height - 1000) ** 2)), wanted = new Set<string>();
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
      const holes = listed.filter(c => Math.abs(c.origin[0] - x) < CELL + 100 && Math.abs(c.origin[1] - z) < CELL + 100).map(c => `${c.origin}:${c.footprint}`).sort().join();
      let cell = this.cells.get(id);
      if (!cell) {
        const frame = frameOf(x, 0, z, CELL, 1, 1);
        if (!frame) continue;
        cell = this.make(id, 'ground', x, z, frame, 'v0');
        cell.holes = holes;
      } else if (cell.holes !== holes) {
        cell.holes = holes;
        cell.version++;
        const renew = (n: Node) => {
          this.rename(n, `v${cell!.version}`);
          n.final = false;
          n.children?.forEach(renew);
        };
        renew(cell.root);
        this.dirty = true;
      }
    }
    this.scanned = camera;
    const failed = answers.find(a => a.status === 'rejected');
    if (failed) {
      this.scanned = undefined;
      throw (failed as PromiseRejectedResult).reason;
    }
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
      if (tile) this.uploads.push({node, tile, name});
      else {
        if (node.gpu) this.gone.push(node.gpu);
        node.gpu = undefined;
        node.empty = true;
        node.shownName = name;
      }
    };
    const work = cell.kind === 'build'
      ? pool.run({kind: 'tile', url: `/tiles/tiles/${name.slice(0, 3)}/${name}.tile`}, cell.x >> 12, cell.z >> 12, priority).then(mesh => done(new GpuTile(mesh, mesh.rects, mesh.quads, TILE), node.lo!, node.hi!, false))
      : pool.run({kind: 'ground', x: cell.x + node.x * size, z: cell.z + node.z * size, level: node.level}, cell.x >> 12, cell.z >> 12, priority).then(r => {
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
    this.missing = 0;
    const want = (node: Node, priority: number, visible: boolean) => {
      if (visible) this.missing++;
      if (!node.loading && now > node.retry && !this.uploads.some(u => u.node === node)) wanted.push({node, priority});
    };
    const ready = (n: Node) => !!n.gpu || !!n.empty && n.shownName === n.name;

    /** What is known below a square, if that covers all of it. */
    const finer = (node: Node, depth: number): Choice[] | undefined => {
      if (node.gpu) {
        node.used = time;
        return [{tile: node.gpu, key: `${idOf(node.gpu)}`}];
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

    const visit = (node: Node, above: Node | undefined, lo: number, hi: number, local: number[]): Choice[] => {
      const scale = 2 ** node.level, size = TILE * scale, x = node.x * size, z = node.z * size;
      lo = node.lo ?? lo;
      hi = node.hi ?? hi;
      const dx = Math.max(x - local[0], 0, local[0] - x - size), dy = Math.max(lo - local[1], 0, local[1] - hi), dz = Math.max(z - local[2], 0, local[2] - z - size);
      const distance = Math.max(1, Math.hypot(dx, dy, dz)), visible = volume.computeVisibility(this.sphereOf(node, lo, hi)) !== Intersect.OUTSIDE;
      const large = scale * pixels / distance / (visible ? 1 : 2.5) > this.detail * (node.cell.kind === 'ground' ? 1.5 : 1);
      const known = node.gpu ? node : above;
      if (node.level && large && !node.final) {
        const children = this.childrenOf(node);
        if (children) {
          node.used = time;
          const parts = children.map(c => visit(c, known, lo, hi, local)), flat = parts.flat();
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
      if (node.gpu) return [{tile: node.gpu, key: `${idOf(node.gpu)}`}];
      if (node.empty) return [];
      const below = finer(node, 2);
      if (below) return below;
      return above?.gpu ? [this.part(node, above)] : [];
    };

    const position = camera.positionWC;
    for (const cell of this.cells.values()) {
      const local = cell.toLocal(position.x, position.y, position.z);
      for (const c of visit(cell.root, undefined, Math.min(0, local[1] - 50), local[1], local)) choices.set(c.key, c);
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
    if (node === above) return {tile: above.gpu!, key: `${idOf(above.gpu!)}`};
    const clip = this.square(node, above);
    return {tile: above.gpu!, clip, key: `${idOf(above.gpu!)}:${clip}`};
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
      sent += tile.bytes;
      this.bytes += tile.bytes;
      if (node.gpu) this.gone.push(node.gpu);
      Object.assign(node, {gpu: tile, shownName: name, empty: false});
      this.dirty = true;
    }

    const progress = this.fading ? Math.min(1, (now - this.fadeStart) / FADE_MS) : 1;
    if (this.fading && progress === 1) {
      this.fading = false;
      this.leaving.forEach(i => i.release());
      this.leaving = [];
      for (const i of this.items.values()) i.fade.y = 0;
    }
    {
      const {seen} = this, moved = !seen || seen.detail !== this.detail || !Cartesian3.equals(position, seen.position) || !Cartesian3.equals(direction, seen.direction);
      if (this.dirty || moved || now - this.selected > 1000) {
        this.dirty = false;
        this.selected = now;
        this.seen = {position: position.clone(), direction: direction.clone(), detail: this.detail};
        const {choices, wanted} = this.select(frameState);
        // a change that is running is finished first, but loading goes on
        if (this.fading) this.dirty = true;
        else this.exchange(choices, now);
        this.wanted = wanted.sort((a, b) => a.priority - b.priority);
        this.start();
        this.clean();
      }
    }

    const at = this.fading ? Math.min(1, (now - this.fadeStart) / FADE_MS) : 1, camera = position;
    if (this.items.size) frameState.commandList.push(coverGlobe);
    for (const list of [this.items.values(), this.leaving]) for (const item of list) {
      item.fade.x = at;
      const p = item.tile.toLocal(camera.x, camera.y, camera.z);
      item.draw(frameState, this.look, new Cartesian3(p[0], p[1], p[2]));
    }
  }

  private exchange(choices: Map<string, Choice>, now: number) {
    const next = new Map<string, Item>();
    let changed = false;
    for (const [key, c] of choices) {
      let item = this.items.get(key);
      if (!item) {
        item = new Item(c.tile, c.clip as Clip | undefined);
        item.fade.y = 1;
        changed = true;
      }
      next.set(key, item);
    }
    for (const [key, item] of this.items) if (!next.has(key)) {
      item.fade.y = -1;
      this.leaving.push(item);
      changed = true;
    }
    this.items = next;
    if (changed) {
      this.fading = true;
      this.fadeStart = now;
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

  /** Height in metres of the highest block at a place, if something is loaded there. */
  getHeight(place: Cartographic): number | undefined {
    let p: {x: number; y: number};
    try {
      p = BTE_PROJECTION.fromGeo({lon: CesiumMath.toDegrees(place.longitude), lat: CesiumMath.toDegrees(place.latitude)});
    } catch {
      return undefined;
    }
    let best: number | undefined;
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
      const scale = 2 ** finest.level, u = x / scale - finest.x * TILE, v = z / scale - finest.z * TILE, top = finest.gpu.topAt(u, v);
      if (top === undefined) continue;
      const height = Cartographic.fromCartesian(finest.gpu.position(u, top, v)).height;
      if (best === undefined || height > best) best = height;
    }
    return best;
  }
}
