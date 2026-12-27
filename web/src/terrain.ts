import {Color, Credit, CustomHeightmapTerrainProvider, Event, ImageryLayer, Rectangle, WebMercatorTilingScheme, type ImageryProvider, type Viewer} from 'cesium';
import type {Group, Manifest} from './world';
import type {Job} from './ground.worker';
import {paperAt, type Style} from './generated';
import {pool} from './jobs';
import {SoftGlobe} from './soft';

const SIZE = 256, SAMPLES = 65;
/** Closer than this, the ground is made of blocks. */
const MAX_HEIGHT_LEVEL = 13, MAX_IMAGE_LEVEL = 13;
/** Natural colours are only seen from far away. */
const MAX_SPACE_LEVEL = 6;
/** The paper map takes at least this long to come or go. */
const FADE_MS = 700;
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
  readonly maximumLevel: number;
  readonly errorEvent = new Event();
  readonly hasAlphaChannel = false;
  readonly credit = new Credit('Land cover: © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021), CC BY 4.0');
  readonly proxy = undefined;
  readonly tileDiscardPolicy = undefined;
  constructor(private readonly style: Style) {
    this.maximumLevel = style === 'space' ? MAX_SPACE_LEVEL : MAX_IMAGE_LEVEL;
  }
  getTileCredits() { return []; }
  pickFeatures() { return undefined; }
  requestImage(x: number, y: number, level: number): Promise<ImageBitmap> | undefined {
    return draw({kind: 'image', x, y, z: level, style: this.style}, x, y);
  }
}

/** The planet below and around the converted worlds. */
export class Ground {
  private shown = new Map<string, Group>();
  private textures = '';
  /** The pictures of the planet that are in use: natural colours below the paper map. */
  private layers: {space?: ImageryLayer; paper: ImageryLayer}[] = [];
  /** How much of the paper map there is. */
  private paper = 1;
  /** Time of the last frame, and since when both pictures have been loading, if they still are. */
  private last = 0;
  private waiting?: number;
  readonly soft: SoftGlobe;

  /** @param plain whether to show the shape of the land only, without generated blocks */
  constructor(private readonly viewer: Viewer, private plain: boolean) {
    this.soft = new SoftGlobe(viewer.scene);
    viewer.scene.preRender.addEventListener(() => this.fade());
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
    if (this.layers.length) this.paint();
  }

  private paint() {
    const old = this.layers.slice(), add = (style: Style, opacity?: () => number) => {
      const layer = this.viewer.imageryLayers.addImageryProvider(new BlockEarthImagery(style) as unknown as ImageryProvider);
      this.soft.add(layer, opacity);
      return layer;
    };
    if (!old.length) this.paper = paperAt(this.viewer.camera.positionCartographic.height);
    this.layers.push(this.plain ? {paper: add('plain')} : {space: add('space'), paper: add('paper', () => this.paper)});
    this.show();
    // the old picture stays below until the new one has had time to load
    if (old.length) setTimeout(() => {
      for (const l of old) for (const layer of [l.space, l.paper]) if (layer) this.viewer.imageryLayers.remove(layer);
      this.layers = this.layers.filter(l => !old.includes(l));
    }, 10_000);
  }

  /** Lets the paper map come and go with the height of the camera, but not before there is something else to see. */
  private fade() {
    const now = performance.now(), passed = Math.min(100, now - this.last), wanted = paperAt(this.viewer.camera.positionCartographic.height);
    this.last = now;
    if (this.show(wanted)) this.waiting = now;
    if (this.waiting !== undefined && (now - this.waiting > 4000 || now - this.waiting > 100 && this.viewer.scene.globe.tilesLoaded)) this.waiting = undefined;
    if (this.waiting === undefined) this.paper += Math.max(-passed / FADE_MS, Math.min(passed / FADE_MS, wanted - this.paper));
    if (this.paper !== wanted) this.viewer.scene.requestRender();
  }

  /**
   * Hides pictures that cannot be seen, so that they are not loaded either.
   * @return whether one appeared
   */
  private show(wanted = this.paper): boolean {
    let appeared = false;
    for (const {space, paper} of this.layers) if (space) for (const [layer, on] of [[space, this.paper < 1 || wanted < 1], [paper, this.paper > 0 || wanted > 0]] as const) {
      if (on && !layer.show) appeared = true;
      if (layer.show !== on) layer.show = on;
    }
    return appeared;
  }
}
