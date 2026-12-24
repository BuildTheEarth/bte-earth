import {Cartesian3, Color, ColorMaterialProperty, ConstantProperty, GeoJsonDataSource, Math as CesiumMath, type Viewer} from 'cesium';

/** A toggleable layer. Adding one to LAYERS is all it takes to show it in the panel. */
export interface LayerDefinition {
  id: string;
  name: string;
  defaultOn: boolean;
  /** The layer is hidden when the camera is higher than this many metres. */
  maxHeight: number;
  /** Returns data for the area around the camera; called again after the camera moves far. */
  load(west: number, south: number, east: number, north: number): Promise<GeoJsonDataSource>;
}

const ROAD_COLORS: Record<string, string> = {highway: '#ff9d5c', major_road: '#ffd76b', minor_road: '#ffffff', path: '#c9e6a5', rail: '#b9a5e6'};
const ROAD_WIDTHS: Record<string, number> = {highway: 5, major_road: 4, minor_road: 2.5, path: 1.5, rail: 2};

export const LAYERS: LayerDefinition[] = [
  {
    id: 'claims', name: 'Claims', defaultOn: true, maxHeight: 60_000,
    async load(w, s, e, n) {
      const source = await GeoJsonDataSource.load(`/api/claims?bbox=${[w, s, e, n].join(',')}`, {clampToGround: true});
      for (const entity of source.entities.values) {
        if (!entity.polygon) continue;
        const finished = entity.properties?.finished?.getValue();
        entity.polygon.material = new ColorMaterialProperty(Color.fromCssColorString(finished ? '#3ddc84' : '#ffb03b').withAlpha(0.4));
      }
      return source;
    },
  },
  {
    id: 'roads', name: 'Roads', defaultOn: false, maxHeight: 15_000,
    async load(w, s, e, n) {
      const source = await GeoJsonDataSource.load(`/api/roads?bbox=${[w, s, e, n].join(',')}`, {clampToGround: true});
      for (const entity of source.entities.values) {
        if (!entity.polyline) continue;
        const kind = entity.properties?.kind?.getValue() ?? '';
        entity.polyline.material = new ColorMaterialProperty(Color.fromCssColorString(ROAD_COLORS[kind] ?? '#ffffff').withAlpha(0.85));
        entity.polyline.width = new ConstantProperty(ROAD_WIDTHS[kind] ?? 2);
      }
      return source;
    },
  },
];

/** Keeps one layer's data in step with the camera. */
export class LayerController {
  private source?: GeoJsonDataSource;
  private loadedAt?: Cartesian3;
  private loading = false;

  constructor(private readonly viewer: Viewer, readonly definition: LayerDefinition, public enabled: boolean) {}

  async update() {
    const camera = this.viewer.camera, height = camera.positionCartographic.height;
    const visible = this.enabled && height < this.definition.maxHeight;
    if (this.source) this.source.show = visible;
    if (!visible || this.loading) return;
    if (this.loadedAt && Cartesian3.distance(this.loadedAt, camera.positionWC) < 1500) return;
    this.loading = true;
    try {
      const at = camera.positionWC.clone();
      const lon = CesiumMath.toDegrees(camera.positionCartographic.longitude), lat = CesiumMath.toDegrees(camera.positionCartographic.latitude);
      const dLat = 0.035, dLon = dLat / Math.max(0.2, Math.cos(camera.positionCartographic.latitude));
      const next = await this.definition.load(lon - dLon, lat - dLat, lon + dLon, lat + dLat);
      next.show = this.enabled;
      await this.viewer.dataSources.add(next);
      if (this.source) this.viewer.dataSources.remove(this.source, true);
      this.source = next;
      this.loadedAt = at;
    } catch (error) {
      console.error(`Layer ${this.definition.id} failed to load`, error);
    } finally {
      this.loading = false;
    }
  }
}
