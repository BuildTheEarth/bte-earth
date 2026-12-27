import {Color, Credit, CustomHeightmapTerrainProvider, Event, ImageryLayer, Rectangle, WebMercatorTilingScheme, type ImageryProvider, type Viewer} from 'cesium';
import type {Group, Manifest} from './world';
import type {Job} from './ground.worker';
import {pool} from './jobs';
import {SoftGlobe} from './soft';

const SIZE = 256, SAMPLES = 65;
/** Closer than this, the ground is made of blocks. */
const MAX_HEIGHT_LEVEL = 13, MAX_IMAGE_LEVEL = 13;
export const tilingScheme = new WebMercatorTilingScheme();

/** Pictures and heights come after the blocks around the camera, unless that is so high up that there are none. */
let priority = 0;
/** Work for a tile of the globe; nothing if the threads are busy, and Cesium asks again in the next frame. */
function draw<K extends 'image' | 'heights'>(job: Job & {kind: K}, x: number, y: number) {
  return pool.room ? pool.run<K>(job, x, y, priority) : undefined;
}

/** Height of the ground in metres at any place on the planet, also where nothing is loaded yet. */
export function groundHeight(lon: number, lat: number): Promise<number> {
  return pool.run({kind: 'height', lon, lat}, Math.round(lon * 10), Math.round(lat * 10), -1);
}

function createTerrain() {
  const provider = new CustomHeightmapTerrainProvider({
    width: SAMPLES, height: SAMPLES, tilingScheme,
    credit: new Credit('Elevation: Mapzen terrain tiles'),
    callback: ((x: number, y: number, level: number) => draw({kind: 'heights', x, y, z: level, samples: SAMPLES}, x, y)) as CustomHeightmapTerrainProvider.GeometryCallback,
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
  constructor(private readonly plain: boolean) {}
  getTileCredits() { return []; }
  pickFeatures() { return undefined; }
  requestImage(x: number, y: number, level: number): Promise<ImageBitmap> | undefined {
    return draw({kind: 'image', x, y, z: level, plain: this.plain}, x, y);
  }
}

/** The planet below and around the converted worlds. */
export class Ground {
  private shown = new Map<string, Group>();
  private textures = '';
  private layer?: ImageryLayer;
  readonly soft: SoftGlobe;

  /** @param plain whether to show the shape of the land only, without generated blocks */
  constructor(private readonly viewer: Viewer, private plain: boolean) {
    this.soft = new SoftGlobe(viewer.scene);
    // map tiles end at 85 degrees; ice covers the rest
    viewer.scene.preRender.addEventListener(() => priority = viewer.camera.positionCartographic.height > 10_000 ? 0 : 3000);
    const ice = Color.fromCssColorString('#eef6f8');
    viewer.entities.add({rectangle: {coordinates: Rectangle.fromDegrees(-180, 84.9, 180, 90), height: 0, material: ice}});
    viewer.entities.add({rectangle: {coordinates: Rectangle.fromDegrees(-180, -90, 180, -84.9), height: 2700, material: ice}});
  }

  /**
   * Redraws the planet if the worlds on it changed.
   * @param near whether changes in a group are worth redrawing everything
   * @return whether it was redrawn
   */
  update(manifest: Manifest, near: (group: Group) => boolean): boolean {
    const now = new Map(manifest.groups.map(g => [g.uri, g]));
    const changed = manifest.textures.uri !== this.textures || [...now.values()].some(g => !this.shown.has(g.uri) && near(g)) || [...this.shown.values()].some(g => !now.has(g.uri) && near(g));
    if (!changed) return false;
    this.shown = now;
    this.textures = manifest.textures.uri;
    this.viewer.terrainProvider = createTerrain();
    this.paint();
    return true;
  }

  showPlain(plain: boolean) {
    if (plain === this.plain) return;
    this.plain = plain;
    if (this.layer) this.paint();
  }

  private paint() {
    const old = this.layer;
    this.layer = this.viewer.imageryLayers.addImageryProvider(new BlockEarthImagery(this.plain) as unknown as ImageryProvider);
    this.soft.add(this.layer);
    // the old picture stays below until the new one has had time to load
    if (old) setTimeout(() => this.viewer.imageryLayers.remove(old), 10_000);
  }
}
