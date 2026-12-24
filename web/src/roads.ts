import {Credit, Event, ImageryLayer, type ImageryProvider, type Viewer} from 'cesium';
import {pool} from './jobs';
import type {Layer} from './layers';
import {StreetNames} from './names';
import {PHONE} from './quality';
import type {SoftGlobe} from './soft';
import {tilingScheme} from './terrain';
import type {MinecraftWorld} from './world';

/** Roads for the globe, where there are no blocks. */
class RoadImagery {
  readonly tilingScheme = tilingScheme;
  readonly rectangle = tilingScheme.rectangle;
  readonly tileWidth = 256;
  readonly tileHeight = 256;
  readonly minimumLevel = 0;
  readonly maximumLevel = 14;
  readonly errorEvent = new Event();
  readonly hasAlphaChannel = true;
  readonly credit = undefined;
  readonly proxy = undefined;
  readonly tileDiscardPolicy = undefined;
  getTileCredits() { return []; }
  pickFeatures() { return undefined; }
  requestImage(x: number, y: number, z: number): Promise<ImageBitmap> | undefined {
    // after the ground itself; Cesium asks again if the threads are busy
    return pool.room ? pool.run({kind: 'roadImage', x, y, z, size: PHONE ? 256 : 512}, x, y, 5000) : undefined;
  }
}

/** Roads and street names from OpenStreetMap, painted on whatever ground there is. */
export class RoadsLayer implements Layer {
  readonly definition = {id: 'roads', name: 'Roads', icon: 'roads', hint: 'With street names', defaultOn: false} as const;
  readonly names: StreetNames;
  private images?: ImageryLayer;

  constructor(private readonly viewer: Viewer, private readonly world: MinecraftWorld, private readonly soft: () => SoftGlobe, public enabled: boolean) {
    this.names = new StreetNames(viewer, world);
    viewer.creditDisplay.addStaticCredit(new Credit('Roads and borders: © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, <a href="https://openmaptiles.org">OpenMapTiles</a>, <a href="https://openfreemap.org">OpenFreeMap</a>'));
  }

  update() {
    this.world.showRoads(this.enabled);
    this.names.enabled = this.enabled;
    if (this.enabled && !this.images) {
      this.images = this.viewer.imageryLayers.addImageryProvider(new RoadImagery() as unknown as ImageryProvider);
      this.soft().add(this.images);
    }
    if (!this.images) return;
    this.images.show = this.enabled;
    this.viewer.imageryLayers.raiseToTop(this.images); // the ground may have been drawn anew
  }
}
