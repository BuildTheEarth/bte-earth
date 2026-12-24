import {VectorTile, VectorTileFeature} from '@mapbox/vector-tile';
import {PbfReader} from 'pbf';

/** Beyond this, the source has no more detail that can be seen. */
export const MAX_BORDER_LEVEL = 12;
/** What a line separates: countries, their regions, provinces or counties, municipalities. */
export const COUNTRY = 0, REGION = 1, PROVINCE = 2, TOWN = 3;

export type Point = [number, number];

/** Parts of a line inside the square from 0 to size, so that neighbouring squares meet but never overlap. */
export function clip(line: Point[], size: number): Point[][] {
  const out: Point[][] = [];
  let part: Point[] = [];
  const end = () => {
    if (part.length > 1) out.push(part);
    part = [];
  };
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]], d = [b[0] - a[0], b[1] - a[1]];
    let from = 0, to = 1;
    for (const axis of [0, 1]) {
      if (!d[axis]) {
        if (a[axis] < 0 || a[axis] > size) to = -1;
        continue;
      }
      const t = [-a[axis] / d[axis], (size - a[axis]) / d[axis]];
      from = Math.max(from, Math.min(...t));
      to = Math.min(to, Math.max(...t));
    }
    if (from >= to) {
      end();
      continue;
    }
    if (from > 0) end();
    if (!part.length) part.push([a[0] + d[0] * from, a[1] + d[1] * from]);
    part.push([a[0] + d[0] * to, a[1] + d[1] * to]);
    if (to < 1) end();
  }
  end();
  return out;
}

/** Leaves out points that lie within the tolerance of the line between their neighbours (Douglas-Peucker). */
export function simplify(line: Point[], tolerance: number): Point[] {
  const keep = new Uint8Array(line.length), stack: Point[] = [[0, line.length - 1]];
  keep[0] = keep[line.length - 1] = 1;
  while (stack.length) {
    const [a, b] = stack.pop()!, [ax, ay] = line[a], dx = line[b][0] - ax, dy = line[b][1] - ay, length = dx * dx + dy * dy;
    let worst = tolerance ** 2, at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = line[i][0] - ax, py = line[i][1] - ay, t = length ? Math.max(0, Math.min(1, (px * dx + py * dy) / length)) : 0, d = (px - t * dx) ** 2 + (py - t * dy) ** 2;
      if (d > worst) [worst, at] = [d, i];
    }
    if (at > 0) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return line.filter((_, i) => keep[i]);
}

function kindOf({properties: p}: VectorTileFeature): number | undefined {
  const level = Number(p.admin_level);
  if (p.maritime || !(level >= 2 && level <= 8)) return undefined; // borders at sea, and districts of towns
  // the source also marks lines as disputed, but does so for undisputed ones such as between Belgium and the Netherlands
  return level === 2 ? COUNTRY : level <= 4 ? REGION : level <= 6 ? PROVINCE : TOWN;
}

/** The borders in a map tile of the OpenMapTiles kind, as JSON: [kind, lon, lat, lon, lat, ...] for each line. */
export function packBorders(z: number, x: number, y: number, tile: Uint8Array): Uint8Array {
  const layer = new VectorTile(new PbfReader(tile)).layers.boundary, lines: number[][] = [], n = 2 ** z;
  for (let i = 0; layer && i < layer.length; i++) {
    const feature = layer.feature(i), kind = kindOf(feature);
    if (kind === undefined) continue;
    const size = feature.extent;
    for (const line of feature.loadGeometry()) for (const part of clip(line.map((p): Point => [p.x, p.y]), size)) {
      const points = simplify(part, size / 2048).flatMap(([px, py]) => [
        +((x + px / size) / n * 360 - 180).toFixed(6),
        +(Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + py / size) / n))) * 180 / Math.PI).toFixed(6),
      ]);
      lines.push([kind, ...points]);
    }
  }
  return Buffer.from(JSON.stringify(lines));
}
