/** Pictures of the builds from above, for the globe. Everything is in block positions. */

/** A colour with its opacity, which tells how much of a pixel is built. */
export type Colour = [number, number, number, number];

interface Level {data: Uint8Array | Uint8ClampedArray; width: number; height: number; unit: number}

/** One picture with smaller versions of itself. */
export class Picture {
  private readonly levels: Level[];

  /** @param unit blocks per pixel */
  constructor(readonly x: number, readonly z: number, data: Level['data'], width: number, height: number, unit: number) {
    this.levels = [{data, width, height, unit}];
  }

  get right() { return this.x + this.levels[0].width * this.levels[0].unit; }
  get bottom() { return this.z + this.levels[0].height * this.levels[0].unit; }
  get unit() { return this.levels[0].unit; }

  /** The version with pixels of this many times the size of the finest: 0 for the same, 1 for twice, and so on. */
  level(n: number): Level {
    while (this.levels.length <= n) {
      const from = this.levels.at(-1)!, width = Math.ceil(from.width / 2), height = Math.ceil(from.height / 2), data = new Uint8Array(width * height * 4);
      for (let z = 0; z < height; z++) for (let x = 0; x < width; x++) {
        let r = 0, g = 0, b = 0, a = 0;
        for (let k = 0; k < 4; k++) {
          const u = x * 2 + (k & 1), v = z * 2 + (k >> 1);
          if (u >= from.width || v >= from.height) continue;
          const i = (v * from.width + u) * 4, share = from.data[i + 3];
          r += from.data[i] * share;
          g += from.data[i + 1] * share;
          b += from.data[i + 2] * share;
          a += share;
        }
        if (a) data.set([r / a, g / a, b / a, Math.max(1, a / 4)], (z * width + x) * 4);
      }
      this.levels.push({data, width, height, unit: from.unit * 2});
    }
    return this.levels[n];
  }
}

/** Many pictures of the same scale, which may overlap. */
export class Mosaic {
  private last?: Picture;
  private readonly unit: number = 1;
  /** Finds pictures by place. */
  private readonly squares = new Map<number, Picture[]>();
  private readonly span: number = 1;

  constructor(pictures: Picture[]) {
    if (!pictures.length) return;
    this.unit = pictures[0].unit;
    this.span = Math.max(...pictures.map(p => Math.max(p.right - p.x, p.bottom - p.z)));
    for (const p of pictures) for (const key of new Set([this.key(p.x, p.z), this.key(p.right - 1, p.z), this.key(p.x, p.bottom - 1), this.key(p.right - 1, p.bottom - 1)])) {
      const known = this.squares.get(key);
      if (known) known.push(p);
      else this.squares.set(key, [p]);
    }
  }

  private key(x: number, z: number) {
    return (Math.floor(x / this.span) + 2 ** 20) * 2 ** 21 + Math.floor(z / this.span) + 2 ** 20;
  }

  get empty() {
    return !this.squares.size;
  }

  /** Adds the pixel at a place to a sum. Where pictures meet, each knows a part of it. */
  private add(x: number, z: number, level: number, weight: number, out: Colour) {
    let room = 255;
    const take = (p: Picture) => {
      if (x < p.x || z < p.z || x >= p.right || z >= p.bottom) return;
      const l = p.level(level), i = (Math.floor((z - p.z) / l.unit) * l.width + Math.floor((x - p.x) / l.unit)) * 4, share = Math.min(room, l.data[i + 3]);
      if (!share) return;
      room -= share;
      for (let k = 0; k < 3; k++) out[k] += l.data[i + k] * share * weight;
      out[3] += share * weight;
      if (!room) this.last = p;
    };
    const {last} = this;
    if (last) take(last);
    if (room) for (const p of this.squares.get(this.key(x, z)) ?? []) if (p !== last) take(p);
  }

  /**
   * The colour around a place, averaged over about as much as one pixel of the map shows.
   * @param metres size of a pixel of the map
   * @return whether anything is built there
   */
  at(x: number, z: number, metres: number, out: Colour): boolean {
    out[0] = out[1] = out[2] = out[3] = 0;
    if (this.empty) return false;
    const {unit} = this, level = Math.max(0, Math.round(Math.log2(metres / unit))), size = unit * 2 ** level;
    // between the middles of four pixels, so that nothing jumps
    const u = x / size - 0.5, v = z / size - 0.5, c = Math.floor(u), r = Math.floor(v), a = u - c, b = v - r;
    this.add((c + 0.5) * size, (r + 0.5) * size, level, (1 - a) * (1 - b), out);
    this.add((c + 1.5) * size, (r + 0.5) * size, level, a * (1 - b), out);
    this.add((c + 0.5) * size, (r + 1.5) * size, level, (1 - a) * b, out);
    this.add((c + 1.5) * size, (r + 1.5) * size, level, a * b, out);
    if (!out[3]) return false;
    for (let i = 0; i < 3; i++) out[i] /= out[3];
    out[3] = Math.min(1, out[3] / 255);
    return true;
  }
}
