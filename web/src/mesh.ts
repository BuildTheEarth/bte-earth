// The faces of one tile, in the form the graphics card draws them. Also reads the converter's files; TileWriter.java describes those.

/** Sides in the order they are stored in memory. Sides that are often seen together are next to each other. Each is axis * 2 + (faces the positive direction). */
export const SIDES = [2, 0, 4, 1, 5, 3];
export const RECT_BYTES = 16, QUAD_BYTES = 40;

export interface Mesh {
  /** Earth-centred position of the tile's corner. */
  origin: number[];
  /** Metres that one cell to the east, one unit up and one cell to the south moves, and what is added for x * z. */
  axes: number[];
  /** Blocks per cell and per vertical unit. */
  cell: number;
  unit: number;
  /** Lowest and highest point, in vertical units. */
  lo: number;
  hi: number;
  /** Number of rectangles for each kind (solid, with holes, see-through) and side, in the order of SIDES. */
  rectCounts: number[];
  /** Number of quads of any other shape for each kind. */
  quadCounts: number[];
  /** uint16 plane (1/16) and b; uint8 a, width - 1, height - 1, side | turn << 3; uint8 red, green, blue, 0; uint16 texture, 0 */
  rects: ArrayBuffer;
  /** uint16 x 12 corners; uint8 x 8 texture coordinates; uint8 red, green, blue, 0; uint16 texture, 0 */
  quads: ArrayBuffer;
}

export function readTile(file: ArrayBuffer): Mesh {
  const view = new DataView(file), bytes = new Uint8Array(file);
  if (view.getUint32(0, true) !== 0x34455442) throw new Error('This is not a tile');
  let at = 4;
  const uint = () => view.getUint32((at += 4) - 4, true), float = () => view.getFloat32((at += 4) - 4, true);
  const quadCounts = Array.from({length: 3}, uint), stored = Array.from({length: 18}, uint);
  const origin = Array.from({length: 3}, () => view.getFloat64((at += 8) - 8, true)), axes = Array.from({length: 12}, float);
  const cell = float(), lo = float(), hi = float(), looks = uint(), looksAt = at;
  at += looks * 6;
  const rows = stored.reduce((a, b) => a + b, 0), rects = new ArrayBuffer(rows * RECT_BYTES);

  // where each side goes: they are sorted differently in the file
  const rectCounts = Array.from({length: 18}, (_, i) => stored[Math.floor(i / 6) * 6 + SIDES[i % 6]]), starts = new Array<number>(18);
  for (let i = 0, sum = 0; i < 18; i++) {
    starts[Math.floor(i / 6) * 6 + SIDES[i % 6]] = sum;
    sum += rectCounts[i];
  }
  const short = new Uint16Array(rects), byte = new Uint8Array(rects);
  for (let group = 0, row = 0, plane = 0, b = 0; group < 18; group++) for (let i = 0, to = starts[group] * RECT_BYTES; i < stored[group]; i++, row++, to += RECT_BYTES) {
    const p = at + row;
    plane = plane + bytes[p] + (bytes[p + rows] << 8) & 65535;
    b = b + bytes[p + 2 * rows] + (bytes[p + 3 * rows] << 8) & 65535;
    const look = looksAt + (bytes[p + 7 * rows] | bytes[p + 8 * rows] << 8) * 6;
    short[to >> 1] = plane;
    short[(to >> 1) + 1] = b;
    byte[to + 4] = bytes[p + 4 * rows];
    byte[to + 5] = bytes[p + 5 * rows];
    byte[to + 6] = bytes[p + 6 * rows];
    byte[to + 7] = group % 6 | bytes[look + 3] << 3;
    byte[to + 8] = bytes[look];
    byte[to + 9] = bytes[look + 1];
    byte[to + 10] = bytes[look + 2];
    byte[to + 12] = bytes[look + 4];
    byte[to + 13] = bytes[look + 5];
  }
  at += rows * 9;

  const count = quadCounts.reduce((a, b) => a + b, 0), quads = new ArrayBuffer(count * QUAD_BYTES), corner = new Uint16Array(quads), rest = new Uint8Array(quads), last = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    const p = at + i, to = i * QUAD_BYTES;
    for (let c = 0; c < 12; c++) corner[(to >> 1) + c] = last[c % 3] = last[c % 3] + bytes[p + 2 * c * count] + (bytes[p + (2 * c + 1) * count] << 8) & 65535;
    for (let c = 0; c < 8; c++) rest[to + 24 + c] = bytes[p + (24 + c) * count];
    for (let c = 0; c < 3; c++) rest[to + 32 + c] = bytes[p + (34 + c) * count];
    rest[to + 36] = bytes[p + 32 * count];
    rest[to + 37] = bytes[p + 33 * count];
  }
  if (at + count * 37 !== file.byteLength) throw new Error('The tile has the wrong length');
  return {origin, axes, cell, unit: cell, lo, hi, rectCounts, quadCounts, rects, quads};
}
