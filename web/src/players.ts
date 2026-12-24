import {Billboard, BillboardCollection, Cartesian2, Cartesian3, Color, DistanceDisplayCondition, Ellipsoid, HorizontalOrigin, Label, LabelCollection, LabelStyle, NearFarScalar, ScreenSpaceEventHandler, ScreenSpaceEventType, VerticalOrigin, type Viewer} from 'cesium';
import type {Layer} from './layers';

interface Player {name: string; skin: string; lon: number; lat: number; height: number}
interface Marker {face: Billboard; label: Label; skin: string; from: Cartesian3; to: Cartesian3; start: number; lon: number; lat: number; height: number}

const POLL_MS = 3000, FORGET_MS = 20_000, JUMP_METRES = 200, HEAD = 2.6, FACE_PIXELS = 32, BORDER = 3;

/** Draws a face on a white-edged square. Without a skin it stays a plain grey face. */
function drawFace(skin?: HTMLImageElement): HTMLCanvasElement {
  const canvas = document.createElement('canvas'), size = FACE_PIXELS + 2 * BORDER;
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d')!;
  g.imageSmoothingEnabled = false;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, size, size);
  g.fillStyle = '#7f8c99';
  g.fillRect(BORDER, BORDER, FACE_PIXELS, FACE_PIXELS);
  if (skin) {
    const s = skin.width / 64; // the head, then the hat over it
    for (const x of [8, 40]) g.drawImage(skin, x * s, 8 * s, 8 * s, 8 * s, BORDER, BORDER, FACE_PIXELS, FACE_PIXELS);
  } else {
    g.fillStyle = '#26313d';
    for (const x of [1, 5]) g.fillRect(BORDER + x * 4, BORDER + 16, 8, 4);
  }
  return canvas;
}

/** Shows everyone who is online, anywhere on the planet, and moves them smoothly between updates. */
export class PlayersLayer implements Layer {
  readonly definition = {id: 'players', name: 'Players', defaultOn: true};
  /** Called with the number of players, or undefined while that is unknown. */
  onCount: (count: number | undefined) => void = () => {};
  readonly markers = new Map<string, Marker>();
  private readonly faces: BillboardCollection;
  private readonly labels: LabelCollection;
  private readonly plain = drawFace();
  private readonly skins = new Map<string, Promise<HTMLCanvasElement>>();
  private lastAnswer = 0;
  private loading = false;

  constructor(private readonly viewer: Viewer, public enabled: boolean) {
    const {scene} = viewer;
    this.faces = scene.primitives.add(new BillboardCollection({scene}));
    this.labels = scene.primitives.add(new LabelCollection({scene}));
    scene.preRender.addEventListener(() => this.move());
    setInterval(() => this.update(), POLL_MS);
    document.addEventListener('visibilitychange', () => this.update());
    new ScreenSpaceEventHandler(scene.canvas).setInputAction((click: {position: Cartesian2}) => {
      const id = scene.pick(click.position)?.id, marker = typeof id === 'string' ? this.markers.get(id) : undefined;
      if (marker) this.visit(marker);
    }, ScreenSpaceEventType.LEFT_CLICK);
  }

  async update() {
    this.faces.show = this.labels.show = this.enabled;
    if (!this.enabled) {
      this.clear();
      return;
    }
    if (this.loading || document.hidden) return;
    this.loading = true;
    try {
      const response = await fetch('/api/players', {signal: AbortSignal.timeout(10_000)});
      if (!response.ok) throw new Error(`Players: ${response.status}`);
      const {players}: {players: Player[]} = await response.json();
      if (!this.enabled) return;
      this.lastAnswer = Date.now();
      this.show(players);
      this.onCount(players.length);
    } catch (error) {
      // old positions would be misleading
      if (this.markers.size && Date.now() - this.lastAnswer > FORGET_MS) console.error(error);
      if (Date.now() - this.lastAnswer > FORGET_MS) this.clear();
    } finally {
      this.loading = false;
    }
  }

  private clear() {
    this.show([]);
    this.onCount(undefined);
  }

  private show(players: Player[]) {
    const now = performance.now(), online = new Set(players.map(p => p.name));
    for (const [name, m] of this.markers) if (!online.has(name)) {
      this.faces.remove(m.face);
      this.labels.remove(m.label);
      this.markers.delete(name);
    }
    for (const p of players) {
      const to = Cartesian3.fromDegrees(p.lon, p.lat, p.height + HEAD);
      let m = this.markers.get(p.name);
      if (!m) {
        // drawn over buildings, so that someone inside one can be found; move() hides the far side of the planet
        const common = {id: p.name, position: to, disableDepthTestDistance: Number.POSITIVE_INFINITY, verticalOrigin: VerticalOrigin.BOTTOM};
        m = {
          face: this.faces.add({...common, image: this.plain, scaleByDistance: new NearFarScalar(300, 1, 20_000, 0.55)}),
          label: this.labels.add({
            ...common, text: p.name, font: '600 13px system-ui, sans-serif', style: LabelStyle.FILL, fillColor: Color.WHITE,
            showBackground: true, backgroundColor: Color.fromCssColorString('#11161d').withAlpha(0.8), backgroundPadding: new Cartesian2(6, 4),
            horizontalOrigin: HorizontalOrigin.CENTER, pixelOffset: new Cartesian2(0, -(FACE_PIXELS + 2 * BORDER + 4)), distanceDisplayCondition: new DistanceDisplayCondition(0, 1500),
          }),
          skin: '', from: to, to, start: now, lon: 0, lat: 0, height: 0,
        };
        this.markers.set(p.name, m);
      }
      m.from = Cartesian3.distance(m.to, to) > JUMP_METRES ? to : Cartesian3.clone(m.face.position);
      Object.assign(m, {to, start: now, lon: p.lon, lat: p.lat, height: p.height});
      if (m.skin !== p.skin) {
        m.skin = p.skin;
        const marker = m;
        this.face(p.skin).then(image => {
          if (this.markers.get(p.name) === marker && marker.skin === p.skin) marker.face.image = image as unknown as string;
        });
      }
    }
  }

  private face(skin: string): Promise<HTMLCanvasElement> {
    let face = this.skins.get(skin);
    if (!face) {
      const image = new Image();
      image.src = `/api/skin/${skin}`;
      face = image.decode().then(() => drawFace(image), () => {
        this.skins.delete(skin); // try again next time
        return this.plain;
      });
      this.skins.set(skin, face);
    }
    return face;
  }

  private move() {
    if (!this.enabled || !this.markers.size) return;
    const now = performance.now(), camera = this.viewer.camera.positionWC;
    for (const m of this.markers.values()) {
      const position = Cartesian3.lerp(m.from, m.to, Math.min(1, (now - m.start) / POLL_MS), new Cartesian3());
      m.face.position = m.label.position = position;
      m.face.show = m.label.show = !behindPlanet(camera, position);
    }
  }

  private visit(m: Marker) {
    const pitch = -35 * Math.PI / 180, away = 90, north = away * Math.cos(pitch);
    this.viewer.camera.flyTo({
      destination: Cartesian3.fromDegrees(m.lon, m.lat - north / 111_320, m.height - away * Math.sin(pitch)),
      orientation: {heading: 0, pitch, roll: 0}, duration: 2,
    });
  }
}

/** Whether the line between two points passes through the planet, taken slightly smaller so that valleys count as open. */
function behindPlanet(camera: Cartesian3, point: Cartesian3): boolean {
  const scale = new Cartesian3(...(['x', 'y', 'z'] as const).map(k => 1 / (Ellipsoid.WGS84.radii[k] - 1000)));
  const a = Cartesian3.multiplyComponents(camera, scale, new Cartesian3()), b = Cartesian3.multiplyComponents(point, scale, new Cartesian3());
  const d = Cartesian3.subtract(b, a, new Cartesian3());
  const t = -Cartesian3.dot(a, d) / Cartesian3.dot(d, d);
  if (!(t > 0 && t < 1)) return false;
  return Cartesian3.magnitudeSquared(Cartesian3.add(a, Cartesian3.multiplyByScalar(d, t, d), d)) < 1;
}
