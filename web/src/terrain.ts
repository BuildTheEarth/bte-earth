import {Cartographic, Color, Credit, CustomHeightmapTerrainProvider, Event, ImageryLayer, Rectangle, WebMercatorTilingScheme, type ImageryProvider, type Viewer} from 'cesium';
import type {Group, Manifest} from './world';
import type {Reply, Request, Setup} from './ground.worker';

const SIZE = 256, SAMPLES = 65, MAX_HEIGHT_LEVEL = 14, MAX_IMAGE_LEVEL = 21;
const tilingScheme = new WebMercatorTilingScheme();

/** Spreads drawing work over background threads. The same place always goes to the same thread, which has its data at hand. */
class Pool {
  private readonly workers: Worker[];
  private readonly waiting = new Map<number, {resolve: (value: any) => void; reject: (error: Error) => void}>();
  private next = 0;

  constructor(count: number) {
    this.workers = Array.from({length: count}, () => {
      const w = new Worker(new URL('./ground.worker.ts', import.meta.url), {type: 'module'});
      w.onmessage = ({data}: MessageEvent<Reply>) => {
        const job = this.waiting.get(data.id);
        this.waiting.delete(data.id);
        if (data.error === undefined) job?.resolve(data.result);
        else job?.reject(new Error(data.error));
      };
      w.onerror = event => {
        for (const job of this.waiting.values()) job.reject(new Error(`Ground worker: ${event.message}`));
        this.waiting.clear();
      };
      return w;
    });
  }

  private send(worker: Worker, request: Request): Promise<any> {
    return new Promise((resolve, reject) => {
      this.waiting.set(request.id, {resolve, reject});
      worker.postMessage(request);
    });
  }

  async setup(setup: Setup) {
    await Promise.all(this.workers.map(w => this.send(w, {id: this.next++, kind: 'setup', setup})));
  }

  run(kind: 'image' | 'heights', x: number, y: number, z: number) {
    const shift = Math.max(0, z - 13), i = ((x >> shift) * 7 + (y >> shift) * 13 + Math.min(z, 13)) % this.workers.length;
    return this.send(this.workers[i], {id: this.next++, kind, x, y, z, samples: SAMPLES});
  }
}

const pool = new Pool(Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1)));

/** Height of the ground in metres at any place on the planet, also where nothing is loaded yet. */
export async function groundHeight(lon: number, lat: number): Promise<number> {
  const level = 12, at = Cartographic.fromDegrees(lon, lat), tile = tilingScheme.positionToTileXY(at, level);
  if (!tile) return 0; // next to the poles
  const heights: ArrayLike<number> = await pool.run('heights', tile.x, tile.y, level), r = tilingScheme.tileXYToRectangle(tile.x, tile.y, level);
  const column = Math.round((at.longitude - r.west) / r.width * (SAMPLES - 1)), row = Math.round((r.north - at.latitude) / r.height * (SAMPLES - 1));
  return heights[row * SAMPLES + column] || 0;
}

function createTerrain() {
  const provider = new CustomHeightmapTerrainProvider({
    width: SAMPLES, height: SAMPLES, tilingScheme,
    credit: new Credit('Elevation: Mapzen terrain tiles'),
    callback: (x, y, level) => pool.run('heights', x, y, level),
  });
  // No finer data exists; without this Cesium would keep asking for deeper tiles.
  provider.getTileDataAvailable = (_x, _y, level) => level <= MAX_HEIGHT_LEVEL;
  return provider;
}

/** The planet drawn as Minecraft blocks, for everywhere without converted chunks. */
class BlockEarthImagery {
  readonly tilingScheme = tilingScheme;
  readonly rectangle = tilingScheme.rectangle;
  readonly tileWidth = SIZE;
  readonly tileHeight = SIZE;
  readonly minimumLevel = 0;
  readonly maximumLevel = MAX_IMAGE_LEVEL;
  readonly errorEvent = new Event();
  readonly hasAlphaChannel = false;
  readonly credit = new Credit('Land cover: © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021), CC BY 4.0');
  readonly proxy = undefined;
  readonly tileDiscardPolicy = undefined;
  getTileCredits() { return []; }
  pickFeatures() { return undefined; }
  requestImage(x: number, y: number, level: number): Promise<ImageBitmap> {
    return pool.run('image', x, y, level);
  }
}

/** The planet below and around the converted worlds. */
export class Ground {
  private shown = new Map<string, Group>();
  private textures = '';
  private layer?: ImageryLayer;

  constructor(private readonly viewer: Viewer) {
    // map tiles end at 85 degrees; ice covers the rest
    const ice = Color.fromCssColorString('#eef6f8');
    viewer.entities.add({rectangle: {coordinates: Rectangle.fromDegrees(-180, 84.9, 180, 90), height: 0, material: ice}});
    viewer.entities.add({rectangle: {coordinates: Rectangle.fromDegrees(-180, -90, 180, -84.9), height: 2700, material: ice}});
  }

  /**
   * Redraws the planet if the worlds on it changed.
   * @param near whether changes in a group are worth redrawing everything
   * @return whether it was redrawn
   */
  async update(manifest: Manifest, near: (group: Group) => boolean): Promise<boolean> {
    const now = new Map(manifest.groups.map(g => [g.uri, g]));
    const changed = manifest.textures.uri !== this.textures || [...now.values()].some(g => !this.shown.has(g.uri) && near(g)) || [...this.shown.values()].some(g => !now.has(g.uri) && near(g));
    if (!changed) return false;
    const setup: Setup = {textures: manifest.textures.uri, names: manifest.textures.names, columns: manifest.textures.columns, overview: manifest.overview, groups: manifest.groups.map(g => g.uri)};
    await pool.setup(setup);
    this.shown = now;
    this.textures = manifest.textures.uri;
    this.viewer.terrainProvider = createTerrain();
    const old = this.layer;
    this.layer = this.viewer.imageryLayers.addImageryProvider(new BlockEarthImagery() as unknown as ImageryProvider);
    // the old picture stays below until the new one has had time to load
    if (old) setTimeout(() => this.viewer.imageryLayers.remove(old), 10_000);
    return true;
  }
}
