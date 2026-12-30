import {squaresOf, type Box} from '../../api/src/squares';
import type {IconName} from './icons';
import {Cartesian2, Cartesian3, Cartographic, Color, ColorMaterialProperty, ConstantProperty, GeoJsonDataSource, Math as CesiumMath, PolylineGraphics, type PolygonHierarchy, type Viewer} from 'cesium';

/** What the panel needs to know about any layer. */
export interface Layer {
  readonly definition: {id: string; name: string; icon: IconName; defaultOn: boolean; maxHeight?: number; hint?: string};
  enabled: boolean;
  /** Called after the camera moved or the layer was switched on or off. */
  update(): void;
}

/** A layer with map data around the camera. Adding one to LAYERS is all it takes to show it in the panel. */
export interface LayerDefinition {
  id: string;
  name: string;
  icon: IconName;
  /** One line in the layers sheet. */
  hint?: string;
  defaultOn: boolean;
  /** The layer is hidden when the camera is higher than this many metres. */
  maxHeight: number;
  /** Returns data for the area around the camera; called again after the camera moves far. */
  load(west: number, south: number, east: number, north: number): Promise<GeoJsonDataSource>;
}

/** Claims come in fixed squares of this level of map tiles, which the browser can keep. The same as in apps/api/src/app.ts. */
const LEVEL = 10;

/** Everything that overlaps a box, from the squares it touches. */
async function claims(box: Box) {
  const answers = await Promise.all(squaresOf(box, LEVEL).map(async ([x, y]) => {
    const r = await fetch(`/api/claims/${LEVEL}/${x}/${y}`);
    if (!r.ok) throw new Error(`Claims ${x}/${y}: ${r.status}`);
    return (await r.json()).features as {geometry: {coordinates: unknown[]}}[];
  }));
  const found = new Map<string, object>(); // something on an edge is in both squares
  for (const f of answers.flat()) {
    const at = f.geometry.coordinates.flat(Infinity) as number[], lons = at.filter((_, i) => i % 2 === 0), lats = at.filter((_, i) => i % 2);
    const out = (v: number[], low: number, high: number) => v.every(n => n < low) || v.every(n => n > high);
    if (!out(lons, box[0], box[2]) && !out(lats, box[1], box[3])) found.set(JSON.stringify(f), f);
  }
  return {type: 'FeatureCollection', features: [...found.values()]};
}

/** A thin veil, so that the builds keep their own colours, and a clear edge. */
const COLOURS = {
  finished: [Color.fromCssColorString('#3ddc84').withAlpha(0.14), Color.fromCssColorString('#6ff0a8').withAlpha(0.95)],
  building: [Color.fromCssColorString('#ffb03b').withAlpha(0.14), Color.fromCssColorString('#ffc163').withAlpha(0.95)],
};

export const LAYERS: LayerDefinition[] = [
  {
    id: 'claims', name: 'Claims', icon: 'claims', hint: 'Green is finished, orange is being built', defaultOn: true, maxHeight: 60_000,
    async load(w, s, e, n) {
      const source = await GeoJsonDataSource.load(await claims([w, s, e, n]), {clampToGround: true});
      for (const entity of source.entities.values) {
        if (!entity.polygon) continue;
        entity.polygon.outline = new ConstantProperty(false); // not supported on terrain, so a line of its own
        const [fill, line] = COLOURS[entity.properties?.finished?.getValue() ? 'finished' : 'building'], shape = entity.polygon.hierarchy?.getValue() as PolygonHierarchy | undefined;
        entity.polygon.material = new ColorMaterialProperty(fill);
        if (shape) entity.polyline = new PolylineGraphics({positions: [...shape.positions, shape.positions[0]], width: 2.5, clampToGround: true, material: line});
      }
      return source;
    },
  },
];

/** The point on the globe in the middle of the screen, or below the camera when that shows the sky. */
function lookingAt({camera, scene}: Viewer): Cartesian3 {
  const middle = new Cartesian2(scene.canvas.clientWidth / 2, scene.canvas.clientHeight / 2);
  const below = Cartographic.toCartesian(new Cartographic(camera.positionCartographic.longitude, camera.positionCartographic.latitude));
  const hit = camera.pickEllipsoid(middle);
  return hit && Cartesian3.distance(hit, below) < 30_000 ? hit : below;
}

/** Keeps one layer's data in step with the camera. */
export class LayerController implements Layer {
  private source?: GeoJsonDataSource;
  private loadedAt?: Cartesian3;
  private loadedSize = 0;
  private loading = false;

  constructor(private readonly viewer: Viewer, readonly definition: LayerDefinition, public enabled: boolean) {}

  async update() {
    const camera = this.viewer.camera, height = camera.positionCartographic.height;
    const visible = this.enabled && height < this.definition.maxHeight;
    if (this.source) this.source.show = visible;
    if (!visible || this.loading) return;
    const at = lookingAt(this.viewer);
    // half the size of the loaded area: grows with height, so a tilted view stays filled
    const metres = Math.min(40_000, Math.max(3000, height * 2));
    if (this.loadedAt && Cartesian3.distance(this.loadedAt, at) < this.loadedSize * 0.4 && metres <= this.loadedSize * 1.5) return;
    this.loading = true;
    try {
      const centre = Cartographic.fromCartesian(at);
      const lon = CesiumMath.toDegrees(centre.longitude), lat = CesiumMath.toDegrees(centre.latitude);
      const dLat = metres / 111_320, dLon = dLat / Math.max(0.05, Math.cos(centre.latitude));
      const next = await this.definition.load(lon - dLon, lat - dLat, lon + dLon, lat + dLat);
      next.show = this.enabled;
      await this.viewer.dataSources.add(next);
      if (this.source) this.viewer.dataSources.remove(this.source, true);
      this.source = next;
      this.loadedAt = at;
      this.loadedSize = metres;
    } catch (error) {
      console.error(`Layer ${this.definition.id} failed to load`, error);
    } finally {
      this.loading = false;
    }
  }
}
