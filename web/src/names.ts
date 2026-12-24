import {BoundingSphere, Cartesian3, Cartographic, Intersect, Math as CesiumMath, Matrix4, type Viewer} from 'cesium';
import {tilingScheme} from './terrain';
import type {MinecraftWorld} from './world';

/** A name at one place along its street. */
interface Label {
  text: string;
  /** The whole name. */
  name: string;
  /** Road number on a badge, instead of a name along the street. */
  number: boolean;
  kind: number;
  /** Longitude and latitude in radians. */
  line: [number, number][];
  /** Which stretch of the line the middle is on, and how far along that. */
  at: number;
  part: number;
  /** Metres of street on the shorter side of the middle, doubled. */
  room: number;
  middle: Cartographic;
  /** Earth-centred points, at the height that was last found. */
  points?: Cartesian3[];
  spot: Cartesian3;
  measured: number;
  letters: string[];
  widths: number[];
  width: number;
  size: number;
  strength: number;
  wanted: boolean;
}
interface Square {labels?: Label[]; retry: number}
/** Where the letters of a label go on the screen. */
type Placed = {x: number; y: number; turn: number}[];

const FONT = '"Rubik Variable", Rubik, system-ui, sans-serif', UNITS = 4096, MIN_LEVEL = 6, MAX_LEVEL = 14, KEEP = 160, MOST = 90, CHOOSE_MS = 200, AT_ONCE = 6, FADE_MS = 200;
/** In these the letters of a word join or stack, so that it must be drawn in one piece. */
const JOINED = /[\u0590-\u08ff\u0900-\u109f\u1780-\u17ff\ufb1d-\ufdff\ufe70-\ufeff]/;
const EARTH = 40_075_017;

/** Writes street names along the streets, over the map. They are always upright, never overlap, and leave when there is no room. */
export class StreetNames {
  enabled = false;
  private readonly canvas = document.createElement('canvas');
  private readonly g = this.canvas.getContext('2d')!;
  private readonly squares = new Map<string, Square>();
  private near: Square[] = [];
  private shown = new Set<Label>();
  private chosen = 0;
  private searched?: {position: Cartesian3; direction: Cartesian3};
  /** Height of the ground where it was last measured, for a first guess elsewhere. */
  private usual = 0;
  private last = 0;
  private readonly seen = new Matrix4();
  private readonly toScreen = new Matrix4();
  private blank = true;
  private loading = 0;
  private missing = 0;
  private wide = 0;
  private high = 0;

  constructor(private readonly viewer: Viewer, private readonly world: MinecraftWorld) {
    this.canvas.id = 'names';
    this.canvas.setAttribute('aria-hidden', 'true');
    document.querySelector('#globe')!.after(this.canvas);
    viewer.scene.postRender.addEventListener(() => this.draw());
  }

  waiting(): number {
    return this.enabled ? Math.max(this.loading, this.missing) : 0;
  }

  /** The names on the screen, for the checks. */
  visible(): string[] {
    return [...this.shown].filter(l => l.wanted).map(l => l.text);
  }

  // ---------------------------------------------------------------- loading

  /** Finds the map tiles in view: small ones nearby, with all streets, and larger ones with only the main roads. */
  private search() {
    const {positionWC, positionCartographic: {longitude, latitude, height}} = this.viewer.camera, now = performance.now(), wanted: Square[] = [], missing: {square: Square; at: [number, number, number]; distance: number}[] = [];
    const {camera} = this.viewer, view = camera.frustum.computeCullingVolume(camera.positionWC, camera.directionWC, camera.upWC);
    const horizon = Math.min(Math.max(400_000, height * 1.6), Math.sqrt(Math.max(0, height) * (2 * 6_371_000 + height)) + 5000);
    const visit = (z: number, x: number, y: number) => {
      const r = tilingScheme.tileXYToRectangle(x, y, z), size = EARTH / 2 ** z * Math.cos((r.north + r.south) / 2), half = (r.east - r.west) / 2, center = r.west + half;
      const lon = center + CesiumMath.clamp(CesiumMath.negativePiToPi(longitude - center), -half, half), distance = Cartesian3.distance(Cartesian3.fromRadians(lon, CesiumMath.clamp(latitude, r.south, r.north)), positionWC);
      if (distance > horizon || z > 5 && view.computeVisibility(new BoundingSphere(Cartesian3.fromRadians(center, (r.north + r.south) / 2), size + 500)) === Intersect.OUTSIDE) return;
      if (z < MIN_LEVEL || z < MAX_LEVEL && distance < size * 0.7) {
        for (let i = 0; i < 4; i++) visit(z + 1, x * 2 + (i & 1), y * 2 + (i >> 1));
        return;
      }
      const key = `${z}/${x}/${y}`, square = this.squares.get(key) ?? {retry: 0};
      this.squares.delete(key);
      this.squares.set(key, square); // the most recently used last
      wanted.push(square);
      if (!square.labels && now > square.retry) missing.push({square, at: [z, x, y], distance});
    };
    if (height < 700_000) visit(0, 0, 0);
    // a few at a time, so that the ground does not have to wait
    this.missing = missing.length;
    for (const {square, at} of missing.sort((a, b) => a.distance - b.distance).slice(0, Math.max(0, AT_ONCE - this.loading))) void this.load(square, ...at);
    this.near = wanted;
    for (const key of this.squares.keys()) {
      if (this.squares.size <= Math.max(KEEP, wanted.length)) break;
      this.squares.delete(key);
    }
  }

  private async load(square: Square, z: number, x: number, y: number) {
    square.retry = Infinity;
    this.loading++;
    try {
      const r = await fetch(`/api/names/${z}/${x}/${y}`);
      if (!r.ok) throw new Error(`Street names ${z}/${x}/${y}: ${r.status}`);
      const n = 2 ** z, labels: Label[] = [];
      for (const [text, kind, number, ...steps] of await r.json() as [string, number, number, ...number[]][]) {
        const line: [number, number][] = [];
        for (let i = 0, u = 0, v = 0; i < steps.length; i += 2) {
          u += steps[i];
          v += steps[i + 1];
          line.push([(x + u / UNITS) / n * 2 * Math.PI - Math.PI, Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + v / UNITS) / n)))]);
        }
        this.along(text, text, kind, !!number, line, labels, EARTH / n);
        // "Rue Neuve - Nieuwstraat": one of the two where both do not fit
        const [one, two] = number ? [] : text.split(' - ');
        if (two && one.length > 3) this.along(one, text, kind, false, line, labels, EARTH / n);
      }
      square.labels = labels;
      this.chosen = 0;
    } catch (error) {
      console.error(error);
      square.retry = performance.now() + 5000;
    } finally {
      this.loading--;
      this.searched = undefined; // the next ones
    }
  }

  /** Puts a label in the middle of a line, or several on a long one. */
  private along(text: string, name: string, kind: number, number: boolean, line: [number, number][], out: Label[], square: number) {
    const stretch = Math.cos(line[0][1]), lengths = line.slice(1).map((p, i) => Math.hypot((p[0] - line[i][0]) * stretch, p[1] - line[i][1]) * 6_371_000), total = lengths.reduce((a, b) => a + b, 0);
    const count = Math.max(1, Math.round(total / (number ? square * stretch * 0.6 : 400))), size = kind <= 2 ? 13.5 : kind <= 4 ? 13 : 12;
    const letters = number || JOINED.test(text) ? [text] : Array.from(text.normalize('NFC'));
    this.g.font = `500 ${size}px ${FONT}`;
    // measured in growing pieces, so that the space between two letters is right
    const widths = letters.map((_, i) => this.g.measureText(letters.slice(0, i + 1).join('')).width).map((w, i, all) => w - (i ? all[i - 1] : 0)), width = widths.reduce((a, b) => a + b, 0);
    for (let k = 0; k < count; k++) {
      const middle = total * (k + 0.5) / count;
      let at = 0, before = 0;
      while (at < lengths.length - 1 && before + lengths[at] < middle) before += lengths[at++];
      const part = lengths[at] ? (middle - before) / lengths[at] : 0, [a, b] = [line[at], line[at + 1]];
      out.push({text, name, number, kind, line, at, part, room: 2 * Math.min(middle, total - middle), middle: new Cartographic(a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part), spot: new Cartesian3(), measured: 0, letters, widths, width, size, strength: 0, wanted: false});
    }
  }

  // ---------------------------------------------------------------- placing

  /** @return x and y on the screen and the distance; undefined behind the camera */
  private project(p: Cartesian3): [number, number, number] | undefined {
    const m = this.toScreen as unknown as number[], w = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15];
    if (w < 1) return undefined;
    return [(0.5 + (m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12]) / w / 2) * this.wide, (0.5 - (m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13]) / w / 2) * this.high, w];
  }

  /** Puts the label on the ground. @return false while that is not loaded */
  private measure(label: Label, now: number, far: boolean): boolean {
    // from high above, sea level is close enough, and much quicker
    const height = far ? 0 : this.world.getHeight(label.middle) ?? this.viewer.scene.globe.getHeight(label.middle);
    if (height === undefined) return false;
    if (!far) {
      label.measured = now;
      this.usual = height;
    }
    label.points = label.number ? [] : label.line.map(([lon, lat]) => Cartesian3.fromRadians(lon, lat, height + 0.5));
    Cartesian3.fromRadians(label.middle.longitude, label.middle.latitude, height + 0.5, undefined, label.spot);
    return true;
  }

  private place(label: Label): Placed | undefined {
    const middle = this.project(label.spot);
    if (!middle) return undefined;
    if (label.number) return [{x: middle[0], y: middle[1], turn: 0}];
    // the street on the screen, from the middle in both directions, as far as it is needed
    const need = label.width / 2 + 2, sides = [-1, 1].map(direction => {
      const out: [number, number][] = [[middle[0], middle[1]]];
      let length = 0;
      for (let i = direction < 0 ? label.at : label.at + 1; i >= 0 && i < label.points!.length && length < need; i += direction) {
        const p = this.project(label.points![i]), last = out[out.length - 1];
        if (!p) return undefined;
        const step = Math.hypot(p[0] - last[0], p[1] - last[1]);
        if (step < 0.01) continue;
        length += step;
        out.push([p[0], p[1]]);
      }
      return length < need ? undefined : out;
    });
    if (!sides[0] || !sides[1]) return undefined;
    let path = [...sides[0].reverse(), ...sides[1].slice(1)], start = -need + 2;
    const lengths = (q: [number, number][]) => q.slice(1).map((p, i) => Math.hypot(p[0] - q[i][0], p[1] - q[i][1]));
    let before = sides[0].length - 1;
    // from left to right, so that nothing is upside down
    const point = (d: number): [number, number] => {
      let i = 0;
      while (i < parts.length - 1 && d > parts[i]) d -= parts[i++];
      const t = d / parts[i];
      return [path[i][0] + (path[i + 1][0] - path[i][0]) * t, path[i][1] + (path[i + 1][1] - path[i][1]) * t];
    };
    let parts = lengths(path), offset = parts.slice(0, before).reduce((a, b) => a + b, 0);
    const [a, b] = [point(offset + start), point(offset - start)];
    if (b[0] < a[0]) {
      path = path.reverse();
      before = path.length - 1 - before;
      parts = parts.reverse();
      offset = parts.slice(0, before).reduce((x, y) => x + y, 0);
    }
    const out: Placed = [];
    let d = offset + start, turnBefore: number | undefined;
    for (const width of label.widths) {
      const w = Math.max(width, 6), [p, q] = [point(d + width / 2 - w / 2), point(d + width / 2 + w / 2)], turn = Math.atan2(q[1] - p[1], q[0] - p[0]);
      if (turnBefore !== undefined && Math.abs(CesiumMath.negativePiToPi(turn - turnBefore)) > 0.5) return undefined; // too sharp a bend to read
      turnBefore = turn;
      out.push({x: (p[0] + q[0]) / 2, y: (p[1] + q[1]) / 2, turn});
      d += width;
    }
    return out;
  }

  /** Decides which names there is room for: big roads first, and those that are there already before others. */
  private choose(now: number) {
    const {camera} = this.viewer, focal = this.high / 2 / Math.tan((camera.frustum as any).fovy / 2), candidates: {label: Label; order: number}[] = [], eye = camera.positionWC;
    let late = false;
    const far = camera.positionCartographic.height > 100_000;
    for (const square of this.near) for (const label of square.labels ?? []) {
      // roughly first: most are off the screen or on a street that is too short
      if (!label.measured) Cartesian3.fromRadians(label.middle.longitude, label.middle.latitude, this.usual, undefined, label.spot);
      const p = this.project(label.spot);
      if (!p || p[0] < 0 || p[1] < 0 || p[0] > this.wide || p[1] > this.high || !label.number && label.room * focal / p[2] < label.width) continue;
      // on the other side of the planet
      if (Cartesian3.dot(label.spot, Cartesian3.subtract(eye, label.spot, new Cartesian3())) < 0) continue;
      candidates.push({label, order: label.kind * 3 + (label.number ? 1 : 0) + (label.text === label.name ? 0 : 1) - (label.wanted ? 4 : 0) + p[2] / Math.max(500, camera.positionCartographic.height) * 0.5});
    }
    candidates.sort((a, b) => a.order - b.order);
    const wanted = new Set<Label>(), CELL = 64, taken = new Map<number, [number, number, number][]>(), same = new Map<string, [number, number][]>();
    for (const {label} of candidates) {
      if (wanted.size >= MOST) break;
      // the ground can change while it loads
      if (!label.measured || label.wanted && now - label.measured > 3000) {
        if (!far && performance.now() - now > 6) late = true; // the others next time
        else if (!this.measure(label, now, far) && !label.measured) continue;
        if (late && !label.measured) continue;
      }
      const letters = this.place(label);
      if (!letters) continue;
      const m = letters[letters.length >> 1], others = same.get(label.name) ?? [];
      if (others.some(o => Math.hypot(o[0] - m.x, o[1] - m.y) < (label.number ? 180 : 260))) continue;
      // circles along the text
      const circles: [number, number, number][] = label.letters.length === 1
        ? Array.from({length: Math.ceil(label.width / 12) + 1}, (_, i, n = Math.ceil(label.width / 12)) => [m.x + Math.cos(m.turn) * label.width * (i / n - 0.5), m.y + Math.sin(m.turn) * label.width * (i / n - 0.5), label.number ? 24 : 11])
        : letters.map(l => [l.x, l.y, 10]);
      const cells = (c: [number, number, number]) => [-1, 0, 1].flatMap(i => [-1, 0, 1].map(k => (Math.floor(c[0] / CELL) + i) * 1000 + Math.floor(c[1] / CELL) + k));
      if (circles.some(c => c[0] < 4 || c[1] < 4 || c[0] > this.wide - 4 || c[1] > this.high - 4 || cells(c).some(k => taken.get(k)?.some(o => Math.hypot(o[0] - c[0], o[1] - c[1]) < o[2] + c[2])))) continue;
      for (const c of circles) {
        const k = Math.floor(c[0] / CELL) * 1000 + Math.floor(c[1] / CELL);
        taken.set(k, [...taken.get(k) ?? [], c]);
      }
      same.set(label.name, [...others, [m.x, m.y]]);
      wanted.add(label);
    }
    if (late) this.chosen = now - 900;
    for (const l of this.shown) l.wanted = wanted.has(l);
    for (const l of wanted) {
      l.wanted = true;
      this.shown.add(l);
    }
  }

  // ---------------------------------------------------------------- drawing

  private draw() {
    const {canvas, g} = this, {scene, camera} = this.viewer, now = performance.now(), step = (now - this.last) / FADE_MS;
    this.last = now;
    if (!this.enabled && !this.shown.size) {
      if (!this.blank) g.clearRect(0, 0, canvas.width, canvas.height);
      this.blank = true;
      return;
    }
    const ratio = Math.min(2, devicePixelRatio), wide = scene.canvas.clientWidth, high = scene.canvas.clientHeight;
    const resized = canvas.width !== Math.round(wide * ratio) || canvas.height !== Math.round(high * ratio);
    if (resized) {
      canvas.width = Math.round(wide * ratio);
      canvas.height = Math.round(high * ratio);
    }
    [this.wide, this.high] = [wide, high];
    Matrix4.multiply(camera.frustum.projectionMatrix, camera.viewMatrix, this.toScreen);
    const moved = !Matrix4.equals(this.toScreen, this.seen);
    Matrix4.clone(this.toScreen, this.seen);
    if (this.enabled && (!this.searched || Cartesian3.distance(this.searched.position, camera.positionWC) > Math.max(50, camera.positionCartographic.height * 0.05) || Cartesian3.dot(this.searched.direction, camera.directionWC) < 0.998)) {
      this.searched = {position: camera.positionWC.clone(), direction: camera.directionWC.clone()};
      this.search();
    }
    let changed = moved || resized;
    if (!this.enabled) for (const l of this.shown) l.wanted = false;
    else if (now - this.chosen > (moved ? CHOOSE_MS : 1000) || !this.chosen) {
      this.chosen = now;
      this.choose(now);
      changed = true;
    }
    for (const l of this.shown) {
      const goal = l.wanted ? 1 : 0;
      if (l.strength === goal && goal) continue;
      l.strength = CesiumMath.clamp(l.strength + (goal ? step : -step), 0, 1);
      changed = true;
      if (!l.strength && !goal) this.shown.delete(l);
    }
    if (!changed) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    this.blank = false;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    for (const l of this.shown) {
      const letters = this.place(l);
      if (!letters) continue;
      g.globalAlpha = l.strength;
      g.font = `500 ${l.number ? 11 : l.size}px ${FONT}`;
      if (l.number) {
        const [{x, y}] = letters, w = Math.round(l.width * 11 / l.size) + 10;
        g.setTransform(ratio, 0, 0, ratio, Math.round(x * ratio), Math.round(y * ratio));
        g.fillStyle = '#ffffff';
        g.fillRect(-w / 2 - 1.5, -9.5, w + 3, 19);
        g.fillStyle = l.kind ? '#3b6fd4' : '#2f7d4f';
        g.fillRect(-w / 2, -8, w, 16);
        g.fillStyle = '#ffffff';
        g.fillText(l.text, 0, 0.5);
        continue;
      }
      g.lineWidth = 3.5;
      g.strokeStyle = 'rgba(255, 255, 255, 0.95)';
      g.fillStyle = l.kind <= 2 ? '#4a3a12' : '#3a424d';
      for (const halo of [true, false]) letters.forEach(({x, y, turn}, i) => {
        const c = Math.cos(turn) * ratio, s = Math.sin(turn) * ratio;
        g.setTransform(c, s, -s, c, x * ratio, y * ratio);
        if (halo) g.strokeText(l.letters[i], 0, 0);
        else g.fillText(l.letters[i], 0, 0);
      });
    }
  }
}
