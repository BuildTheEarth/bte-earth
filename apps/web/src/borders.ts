import {ArcType, Cartesian3, Color, GeometryInstance, GroundPolylineGeometry, GroundPolylinePrimitive, Material, Math as CesiumMath, PolylineMaterialAppearance, PrimitiveCollection, WebMercatorTilingScheme, type Viewer} from 'cesium';
import type {Layer} from './layers';
import type {MapNames} from './names';

/** One square of the map with the borders in it. */
interface Square {
  z: number;
  x: number;
  y: number;
  /** Drawn on the ground, one per kind of border; empty until it is loaded. */
  lines?: {primitive: GroundPolylinePrimitive; material: Material; kind: number}[];
  /** 0 is not to be seen. */
  strength: number;
  retry: number;
}

/**
 * How each kind is drawn: countries, regions, provinces, municipalities. The same order as in apps/api/src/borders.ts.
 * Quiet, light and dashed, so that they cannot be taken for roads; only countries have a full line.
 * `within`: height of the camera in metres below which they show; at half of that, they are at full strength.
 */
const LOOKS = [
  {width: 3.5, color: '#ffe3ee', alpha: 0.9, dash: 0, within: Infinity},
  {width: 2.4, color: '#ffe3ee', alpha: 0.8, dash: 14, within: 2_500_000},
  {width: 2.2, color: '#ffe3ee', alpha: 0.75, dash: 10, within: 260_000},
  {width: 2, color: '#ffe3ee', alpha: 0.7, dash: 7, within: 30_000},
];
/** Before this level, there are only countries: from space, regions are a tangle. */
const REGIONS_FROM = 4;
const MIN_LEVEL = 2, MAX_LEVEL = 12, FADE_SECONDS = 0.4, KEEP = 250;
/** The first level with municipalities, and from how many metres away it is used, which is further than its size asks for. */
const TOWNS_FROM = 11, TOWNS_WITHIN = 48_000;
const tiling = new WebMercatorTilingScheme();

/** Borders of countries down to municipalities, and the names of places. Smaller ones appear closer by. Street names belong to the roads. */
export class BordersLayer implements Layer {
  readonly definition = {id: 'borders', name: 'Places and borders', icon: 'borders', hint: 'Countries, towns, parks and stations', defaultOn: true} as const;
  private readonly squares = new Map<string, Square>();
  private readonly drawn = new PrimitiveCollection();
  private wanted = new Set<string>();
  private ready?: Promise<void>;
  private last = performance.now();
  private loading = 0;
  /** Height of the camera when the lines last got their strength. */
  private height = 0;

  constructor(private readonly viewer: Viewer, private readonly names: MapNames, public enabled: boolean) {
    viewer.scene.primitives.add(this.drawn);
    viewer.scene.preRender.addEventListener(() => this.fade());
    viewer.camera.changed.addEventListener(() => this.update());
  }

  /** How many squares are still being loaded for the current view. */
  waiting(): number {
    return this.enabled ? this.loading : 0;
  }

  update() {
    this.names.show('places', this.enabled);
    this.names.show('spots', this.enabled);
    if (!this.enabled) {
      this.wanted = new Set();
      return;
    }
    // without this, lines could be drawn too low or too high in mountains
    this.ready ??= GroundPolylinePrimitive.initializeTerrainHeights();
    const now = performance.now(), {positionWC, positionCartographic} = this.viewer.camera, height = Math.max(0, positionCartographic.height);
    const horizon = Math.sqrt(height * (2 * 6_371_000 + height)) + 20_000, wanted = new Set<string>();
    const visit = (z: number, x: number, y: number) => {
      const r = tiling.tileXYToRectangle(x, y, z), size = 40_075_017 / 2 ** z * Math.cos((r.north + r.south) / 2);
      // the point of the square that is closest to the camera
      let lon = positionCartographic.longitude;
      const off = CesiumMath.negativePiToPi(lon - (r.west + r.east) / 2), half = (r.east - r.west) / 2;
      lon = (r.west + r.east) / 2 + CesiumMath.clamp(off, -half, half);
      const near = Cartesian3.fromRadians(lon, CesiumMath.clamp(positionCartographic.latitude, r.south, r.north)), distance = Cartesian3.distance(near, positionWC);
      if (distance > horizon) return;
      if (z < MIN_LEVEL || z < MAX_LEVEL && distance < Math.max(size * 0.6, z < TOWNS_FROM ? TOWNS_WITHIN : 0)) {
        for (let i = 0; i < 4; i++) visit(z + 1, x * 2 + (i & 1), y * 2 + (i >> 1));
        return;
      }
      const key = `${z}/${x}/${y}`;
      wanted.add(key);
      let square = this.squares.get(key);
      if (!square) this.squares.set(key, square = {z, x, y, strength: 0, retry: 0});
      else {
        // the most recently used last
        this.squares.delete(key);
        this.squares.set(key, square);
      }
      if (!square.lines && now > square.retry) void this.load(key, square);
    };
    visit(0, 0, 0);
    this.wanted = wanted;
    for (const [key, square] of this.squares) {
      if (this.squares.size <= KEEP) break;
      if (wanted.has(key) || square.strength || square.retry === Infinity) continue;
      for (const {primitive} of square.lines ?? []) this.drawn.remove(primitive);
      this.squares.delete(key);
    }
  }

  private async load(key: string, square: Square) {
    square.retry = Infinity; // not again meanwhile
    this.loading++;
    try {
      const [answer] = await Promise.all([fetch(`/api/borders/${key}`), this.ready]);
      if (!answer.ok) throw new Error(`Borders ${key}: ${answer.status}`);
      const kinds: GeometryInstance[][] = LOOKS.map(() => []);
      for (const [kind, ...at] of await answer.json() as number[][]) {
        if (kind && square.z < REGIONS_FROM) continue;
        const positions = Cartesian3.fromDegreesArray(at);
        // points on top of each other are not a line
        if (positions.some((p, i) => i && Cartesian3.distance(p, positions[i - 1]) > 0.1))
          // straight on the map, as the source draws them: the shortest way over the planet would leave a border along a parallel
          kinds[kind].push(new GeometryInstance({geometry: new GroundPolylineGeometry({positions, width: LOOKS[kind].width, arcType: ArcType.RHUMB})}));
      }
      square.lines = kinds.flatMap((geometryInstances, kind) => {
        if (!geometryInstances.length) return [];
        const look = LOOKS[kind], color = Color.fromCssColorString(look.color).withAlpha(0);
        const material = look.dash ? Material.fromType('PolylineDash', {color, gapColor: Color.TRANSPARENT, dashLength: look.dash})
          : Material.fromType('PolylineOutline', {color, outlineColor: Color.fromCssColorString('#141e2d').withAlpha(0), outlineWidth: 1});
        // small borders are painted first, so that a country's lies on top
        const primitive = this.drawn.add(new GroundPolylinePrimitive({geometryInstances, appearance: new PolylineMaterialAppearance({material}), show: true}), kind === 0 ? undefined : 0);
        return [{primitive, material, kind}];
      });
      square.retry = 0;
    } catch (error) {
      console.error(error);
      square.retry = performance.now() + 5000;
    } finally {
      this.loading--;
    }
  }

  /** Squares fade in once they are ready, and the ones they replace only leave after that, so lines never blink. */
  private fade() {
    const now = performance.now(), step = Math.min(0.1, (now - this.last) / 1000) / FADE_SECONDS;
    this.last = now;
    const height = Math.max(0, this.viewer.camera.positionCartographic.height);
    const ready = (s: Square | undefined) => !!s?.lines?.every(l => l.primitive.ready);
    const missing = [...this.wanted].filter(key => !ready(this.squares.get(key))).map(key => this.squares.get(key)!);
    for (const [key, square] of this.squares) {
      if (!square.lines) continue;
      const covers = (o: Square) => {
        const [a, b] = o.z > square.z ? [square, o] : [o, square], shift = b.z - a.z;
        return b.x >> shift === a.x && b.y >> shift === a.y;
      };
      const goal = this.wanted.has(key) || square.strength && missing.some(covers) ? 1 : 0;
      if (goal === square.strength && (!goal || height === this.height) || !ready(square) && goal) {
        // something hidden costs nothing, but has to be prepared once
        for (const {primitive} of square.lines) if (!square.strength && primitive.ready) primitive.show = false;
        continue;
      }
      square.strength = CesiumMath.clamp(square.strength + (goal ? step : -step), 0, 1);
      for (const {primitive, material, kind} of square.lines) {
        const {alpha, within} = LOOKS[kind], strength = square.strength * CesiumMath.clamp(2 - 2 * height / within, 0, 1);
        primitive.show = strength > 0;
        material.uniforms.color.alpha = alpha * strength;
        if (kind === 0) material.uniforms.outlineColor.alpha = 0.6 * strength;
      }
    }
    this.height = height;
  }
}
