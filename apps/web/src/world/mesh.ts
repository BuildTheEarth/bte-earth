// The faces of one tile, in the form the graphics card draws them. Also reads the converter's files; TileWriter.java describes those.

/** Sides in the order they are stored in memory. Sides that are often seen together are next to each other. Each is axis * 2 + (faces the positive direction). */
export const SIDES = [2, 0, 4, 1, 5, 3]
export const RECT_BYTES = 16
export const QUAD_BYTES = 40

export interface Mesh {
	/** Earth-centred position of the tile's corner. */
	origin: number[]
	/** Metres that one cell to the east, one unit up and one cell to the south moves, and what is added for x * z. */
	axes: number[]
	/** Blocks per cell and per vertical unit. */
	cell: number
	unit: number
	/** Lowest and highest point, in vertical units. */
	lo: number
	hi: number
	/** Number of rectangles for each kind (solid, with holes, see-through) and side, in the order of SIDES. */
	rectCounts: number[]
	/** Number of quads of any other shape for each kind. */
	quadCounts: number[]
	/** uint16 plane (1/16) and b; uint8 a, width - 1, height - 1, side | turn << 3; uint8 red, green, blue, 0; uint16 texture, 0 */
	rects: ArrayBuffer
	/** uint16 x 12 corners; uint8 x 8 texture coordinates; uint8 red, green, blue, 0; uint16 texture, 0 */
	quads: ArrayBuffer
	/** Heads with their own picture, as quads whose texture is the number of the picture. */
	heads?: ArrayBuffer
	/** Number of those pictures. */
	pictures?: number
	/** Level quads, such as the tops of slabs: west, north, east, south, height, and 1 for those facing up or 0 for down. */
	flats?: Float32Array
}

export function readTile(file: ArrayBuffer): Mesh {
	const view = new DataView(file)
	const bytes = new Uint8Array(file)
	const magic = view.getUint32(0, true)
	const withHeads = magic === 0x35455442
	if (magic !== 0x34455442 && !withHeads) throw new Error('This is not a tile')
	let at = 4
	const uint = () => view.getUint32((at += 4) - 4, true)
	const float = () => view.getFloat32((at += 4) - 4, true)
	const quadCounts = Array.from({ length: 3 }, uint)
	const stored = Array.from({ length: 18 }, uint)
	const origin = Array.from({ length: 3 }, () => view.getFloat64((at += 8) - 8, true))
	const axes = Array.from({ length: 12 }, float)
	const cell = float()
	const lo = float()
	const hi = float()
	const looks = uint()
	const looksAt = at
	at += looks * 6
	const rows = stored.reduce((a, b) => a + b, 0)
	const rects = new ArrayBuffer(rows * RECT_BYTES)

	// where each side goes: they are sorted differently in the file
	const rectCounts = Array.from({ length: 18 }, (_, i) => stored[Math.floor(i / 6) * 6 + SIDES[i % 6]])
	const starts = new Array<number>(18)
	for (let i = 0, sum = 0; i < 18; i++) {
		starts[Math.floor(i / 6) * 6 + SIDES[i % 6]] = sum
		sum += rectCounts[i]
	}
	const short = new Uint16Array(rects)
	const byte = new Uint8Array(rects)
	for (let group = 0, row = 0, plane = 0, b = 0; group < 18; group++)
		for (let i = 0, to = starts[group] * RECT_BYTES; i < stored[group]; i++, row++, to += RECT_BYTES) {
			const p = at + row
			plane = (plane + bytes[p] + (bytes[p + rows] << 8)) & 65535
			b = (b + bytes[p + 2 * rows] + (bytes[p + 3 * rows] << 8)) & 65535
			const look = looksAt + (bytes[p + 7 * rows] | (bytes[p + 8 * rows] << 8)) * 6
			short[to >> 1] = plane
			short[(to >> 1) + 1] = b
			byte[to + 4] = bytes[p + 4 * rows]
			byte[to + 5] = bytes[p + 5 * rows]
			byte[to + 6] = bytes[p + 6 * rows]
			byte[to + 7] = (group % 6) | (bytes[look + 3] << 3)
			byte[to + 8] = bytes[look]
			byte[to + 9] = bytes[look + 1]
			byte[to + 10] = bytes[look + 2]
			byte[to + 12] = bytes[look + 4]
			byte[to + 13] = bytes[look + 5]
		}
	at += rows * 9

	const count = quadCounts.reduce((a, b) => a + b, 0)
	const quads = new ArrayBuffer(count * QUAD_BYTES)
	const corner = new Uint16Array(quads)
	const rest = new Uint8Array(quads)
	const last = [0, 0, 0]
	for (let i = 0; i < count; i++) {
		const p = at + i
		const to = i * QUAD_BYTES
		for (let c = 0; c < 12; c++)
			corner[(to >> 1) + c] = last[c % 3] =
				(last[c % 3] + bytes[p + 2 * c * count] + (bytes[p + (2 * c + 1) * count] << 8)) & 65535
		for (let c = 0; c < 8; c++) rest[to + 24 + c] = bytes[p + (24 + c) * count]
		for (let c = 0; c < 3; c++) rest[to + 32 + c] = bytes[p + (34 + c) * count]
		rest[to + 36] = bytes[p + 32 * count]
		rest[to + 37] = bytes[p + 33 * count]
	}
	at += count * 37
	let heads: ArrayBuffer | undefined
	let pictures = 0
	if (withHeads) {
		const n = view.getUint32(at, true)
		at += 4
		heads = headQuads(bytes.subarray(at, at + n * 7), n)
		pictures = view.getUint32(file.byteLength - 4, true)
		at += n * 7 + pictures * 64 + 4
	}
	if (at !== file.byteLength) throw new Error('The tile has the wrong length')
	return { origin, axes, cell, unit: cell, lo, hi, rectCounts, quadCounts, rects, quads, heads, pictures }
}

/** Finds the level ones among the first quads. Together with the rectangles they tell what is solid. */
export function levelQuads(quads: ArrayBuffer, count: number): Float32Array {
	const c = new Uint16Array(quads)
	const found: number[] = []
	for (let i = 0; i < count; i++) {
		const at = (i * QUAD_BYTES) / 2
		const y = c[at + 1]
		if (c[at + 4] !== y || c[at + 7] !== y || c[at + 10] !== y) continue
		const xs = [c[at], c[at + 3], c[at + 6], c[at + 9]]
		const zs = [c[at + 2], c[at + 5], c[at + 8], c[at + 11]]
		// corners go counter-clockwise when seen from the side that it faces
		const turn = (zs[1] - zs[0]) * (xs[2] - xs[0]) - (xs[1] - xs[0]) * (zs[2] - zs[0])
		if (turn)
			found.push(
				Math.min(...xs) / 256 - 1,
				Math.min(...zs) / 256 - 1,
				Math.max(...xs) / 256 - 1,
				Math.max(...zs) / 256 - 1,
				y / 32,
				turn > 0 ? 1 : 0,
			)
	}
	return Float32Array.from(found)
}

/** The six sides of a head: where its picture starts, and its directions to the outside, to the right and up, as [to the head's front, to its left, up]. */
const HEAD_SIDES: [u: number, v: number, out: number[], right: number[], up: number[], flipped?: boolean][] = [
	[8, 8, [1, 0, 0], [0, 1, 0], [0, 0, 1]],
	[24, 8, [-1, 0, 0], [0, -1, 0], [0, 0, 1]],
	[0, 8, [0, -1, 0], [1, 0, 0], [0, 0, 1]],
	[16, 8, [0, 1, 0], [-1, 0, 0], [0, 0, 1]],
	[8, 0, [0, 0, 1], [0, 1, 0], [-1, 0, 0]],
	[16, 0, [0, 0, -1], [0, 1, 0], [1, 0, 0], true],
]

/** Heads as quads, in the shape that the game gives them: a cube of half a block, and a slightly larger one for what is worn over it. */
export function headQuads(rows: Uint8Array, n: number): ArrayBuffer {
	const out = new ArrayBuffer(n * 12 * QUAD_BYTES)
	const short = new Uint16Array(out)
	const byte = new Uint8Array(out)
	for (let i = 0, to = 0; i < n; i++) {
		const at = (column: number) => rows[i + column * n]
		const turn = at(4)
		const wall = turn >= 16
		const angle = ((wall ? turn * 4 : turn) * Math.PI) / 8
		const front = [Math.sin(angle), 0, -Math.cos(angle)]
		const left = [front[2], 0, -front[0]]
		const picture = at(5) | (at(6) << 8)
		const center = [
			at(0) + 0.5 - (wall ? front[0] / 4 : 0),
			(at(1) | (at(2) << 8)) + (wall ? 0.5 : 0.25),
			at(3) + 0.5 - (wall ? front[2] / 4 : 0),
		]
		const turned = (d: number[]) => [0, 1, 2].map((k) => d[0] * front[k] + d[1] * left[k] + (k === 1 ? d[2] : 0))
		for (const hat of [false, true])
			for (const [u, v, outside, side, up, flipped] of HEAD_SIDES) {
				const [o, r, t] = [outside, side, up].map(turned)
				const half = hat ? 0.25 + 1 / 64 : 0.25
				;[
					[-1, -1],
					[1, -1],
					[1, 1],
					[-1, 1],
				].forEach(([a, b], c) => {
					const p = [0, 1, 2].map((k) => center[k] + half * (o[k] + a * r[k] + b * t[k]))
					short[(to >> 1) + c * 3] = Math.round((p[0] + 1) * 256)
					// the vertical steps are too coarse for the difference between the two cubes, so the outer one is a little higher instead
					short[(to >> 1) + c * 3 + 1] = Math.max(
						0,
						hat && p[1] > center[1] ? Math.ceil(p[1] * 32) : Math.round(p[1] * 32),
					)
					short[(to >> 1) + c * 3 + 2] = Math.round((p[2] + 1) * 256)
					byte[to + 24 + c * 2] = (u + (hat ? 32 : 0) + (a > 0 ? 8 : 0)) * 2
					byte[to + 25 + c * 2] = (v + (b > 0 === !!flipped ? 8 : 0)) * 2
				})
				const [x, y, z] = o.map(Math.abs)
				const light = (x * 0.6 + y * (o[1] > 0 ? 1 : 0.5) + z * 0.8) / (x + y + z)
				byte.fill(255 * light, to + 32, to + 35)
				short[(to >> 1) + 18] = picture
				to += QUAD_BYTES
			}
	}
	return out
}
