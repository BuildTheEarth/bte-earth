import { QUAD_BYTES, RECT_BYTES, SIDES, type Mesh } from './mesh'

// Sorts the faces of a tile into chunks, so that the ones that cannot be seen are never sent through the graphics card.
// In a city that is nearly all of them: rooms, the backs of buildings, and whatever stands behind those.

/** Cells per side of a chunk. Smaller ones hide more, but take longer to go through. */
const CHUNK = 32
/** Directions of rectangles, in the order of SIDES, and of quads, where the last one is for those that are not straight. */
export const RECT_WAYS = 6
export const QUAD_WAYS = 7

/** Faces as whole numbers in a texture, from which the vertex shader takes what it needs. */
export interface FaceData {
	data: Uint32Array
	/** Texels per row, a power of two, and rows. */
	width: number
	height: number
	count: number
	/** For each kind: where the faces of each chunk and direction start, and at the end where the last ones stop. */
	starts: Uint32Array[]
}
export interface Chunks {
	/** What each chunk reaches to, in cells and vertical units: west, bottom, north, east, top, south. */
	boxes: Float32Array
	rects?: FaceData
	quads?: FaceData
	heads?: FaceData
	/** Upward faces, and what else tells solid from air: downward faces, and the surface of water and glass. As rectangles, to look up heights. */
	tops: ArrayBuffer
	below: ArrayBuffer[]
}
/** A tile as the page gets it. */
export type PackedMesh = Omit<Mesh, 'rects' | 'quads' | 'heads'> & { chunks: Chunks; headCount: number }

/** Room for this many texels, in a shape that every graphics card takes. */
function table(texels: number): Pick<FaceData, 'data' | 'width' | 'height'> {
	const width = 2 ** Math.max(5, Math.ceil(Math.log2(Math.sqrt(texels))))
	const height = Math.ceil(texels / width)
	return { data: new Uint32Array(width * height * 4), width, height }
}

/** Puts faces with the same key next to each other. @return where each goes, and where each key starts */
function order(keys: Uint32Array, count: number): [to: Uint32Array, starts: Uint32Array] {
	const starts = new Uint32Array(count + 1)
	for (const k of keys) starts[k + 1]++
	for (let i = 0; i < count; i++) starts[i + 1] += starts[i]
	const next = starts.slice()
	return [keys.map((k) => next[k]++), starts]
}

const split = (starts: Uint32Array, kinds: number, per: number) =>
	Array.from({ length: kinds }, (_, k) => starts.slice(k * per, (k + 1) * per + 1))

/**
 * Two corners per texel, each as three coordinates and one with both texture coordinates.
 * After those of all quads come their colours and textures, two quads per texel.
 */
function packQuads(from: ArrayBuffer, count: number, to: (i: number) => number, starts: Uint32Array[]): FaceData {
	const out = table(2 * count + Math.ceil(count / 2))
	const short = new Uint16Array(from)
	const byte = new Uint8Array(from)
	const target = new Uint16Array(out.data.buffer)
	for (let i = 0; i < count; i++) {
		const s = (i * QUAD_BYTES) / 2
		const t = to(i) * 16
		for (let c = 0; c < 4; c++) {
			for (let k = 0; k < 3; k++) target[t + c * 4 + k] = short[s + c * 3 + k]
			target[t + c * 4 + 3] = byte[s * 2 + 24 + c * 2] | (byte[s * 2 + 25 + c * 2] << 8)
		}
		const rest = count * 16 + to(i) * 4
		for (let k = 0; k < 4; k++) target[rest + k] = short[s + 16 + k]
	}
	return { ...out, count, starts }
}

export function pack(mesh: Mesh): PackedMesh {
	const { rects, quads, heads, ...rest } = mesh
	const nRects = mesh.rectCounts.reduce((a, b) => a + b, 0)
	const nQuads = mesh.quadCounts.reduce((a, b) => a + b, 0)
	const across = 128 / CHUNK
	const levels = Math.max(1, Math.ceil((mesh.hi + 1) / CHUNK))
	const cellOf = (x: number, y: number, z: number) => {
		const at = (v: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor(v / CHUNK)))
		return (at(y, levels) * across + at(z, across)) * across + at(x, across)
	}
	const cells = across * across * levels
	const box = new Float32Array(cells * 6)
	for (let i = 0; i < cells * 6; i++) box[i] = i % 6 < 3 ? Infinity : -Infinity
	const reach = (cell: number, axis: number, lo: number, hi: number) => {
		const i = cell * 6 + axis
		if (lo < box[i]) box[i] = lo
		if (hi > box[i + 3]) box[i + 3] = hi
	}

	const short = new Uint16Array(rects)
	const byte = new Uint8Array(rects)
	const rectCell = new Uint32Array(nRects)
	for (let i = 0; i < nRects; i++) {
		const plane = short[i * 8] / 16
		const b = short[i * 8 + 1]
		const a = byte[i * 16 + 4]
		const w = byte[i * 16 + 5] + 1
		const h = byte[i * 16 + 6] + 1
		const axis = (byte[i * 16 + 7] & 7) >> 1
		// what a and b are along: south and up, east and south, east and up
		const [u, v] = axis === 0 ? [2, 1] : axis === 1 ? [0, 2] : [0, 1]
		const middle = [plane, plane, plane]
		middle[u] = a + w / 2
		middle[v] = b + h / 2
		const cell = (rectCell[i] = cellOf(middle[0], middle[1], middle[2]))
		reach(cell, axis, plane, plane)
		reach(cell, u, a, a + w)
		reach(cell, v, b, b + h)
	}
	const corner = new Uint16Array(quads)
	const quadCell = new Uint32Array(nQuads)
	const quadWay = new Uint8Array(nQuads)
	const p = new Float64Array(12)
	for (let i = 0; i < nQuads; i++) {
		for (let c = 0; c < 12; c++) {
			const v = corner[(i * QUAD_BYTES) / 2 + c]
			p[c] = c % 3 === 1 ? v / 32 : v / 256 - 1
		}
		const cell = (quadCell[i] = cellOf((p[0] + p[6]) / 2, (p[1] + p[7]) / 2, (p[2] + p[8]) / 2))
		let way = 6
		for (let k = 0; k < 3; k++) {
			reach(cell, k, Math.min(p[k], p[3 + k], p[6 + k], p[9 + k]), Math.max(p[k], p[3 + k], p[6 + k], p[9 + k]))
			if (p[k] !== p[3 + k] || p[k] !== p[6 + k] || p[k] !== p[9 + k]) continue
			// corners go counter-clockwise when seen from the side that it faces
			const [u, v] = [(k + 1) % 3, (k + 2) % 3]
			const turn = (p[3 + u] - p[u]) * (p[6 + v] - p[v]) - (p[3 + v] - p[v]) * (p[6 + u] - p[u])
			if (turn) way = SIDES.indexOf(k * 2 + (turn > 0 ? 1 : 0))
		}
		quadWay[i] = way
	}

	// only the chunks that have something in them
	const number = new Int32Array(cells).fill(-1)
	let n = 0
	for (let i = 0; i < cells; i++) if (box[i * 6] <= box[i * 6 + 3]) number[i] = n++
	const boxes = new Float32Array(n * 6)
	for (let i = 0; i < cells; i++) if (number[i] >= 0) boxes.set(box.subarray(i * 6, i * 6 + 6), number[i] * 6)

	const chunks: Chunks = { boxes, tops: slice(mesh, 5), below: [slice(mesh, 0), slice(mesh, 12), slice(mesh, 17)] }
	if (nRects) {
		const keys = new Uint32Array(nRects)
		for (let group = 0, i = 0; group < 18; group++)
			for (const end = i + mesh.rectCounts[group]; i < end; i++)
				keys[i] = (Math.floor(group / 6) * n + number[rectCell[i]]) * RECT_WAYS + (group % 6)
		const [to, starts] = order(keys, 3 * n * RECT_WAYS)
		const out = table(nRects)
		const from = new Uint32Array(rects)
		for (let i = 0; i < nRects; i++) for (let k = 0; k < 4; k++) out.data[to[i] * 4 + k] = from[i * 4 + k]
		chunks.rects = { ...out, count: nRects, starts: split(starts, 3, n * RECT_WAYS) }
	}
	if (nQuads) {
		const keys = new Uint32Array(nQuads)
		for (let kind = 0, i = 0; kind < 3; kind++)
			for (const end = i + mesh.quadCounts[kind]; i < end; i++)
				keys[i] = (kind * n + number[quadCell[i]]) * QUAD_WAYS + quadWay[i]
		const [to, starts] = order(keys, 3 * n * QUAD_WAYS)
		chunks.quads = packQuads(quads, nQuads, (i) => to[i], split(starts, 3, n * QUAD_WAYS))
	}
	const headCount = (heads?.byteLength ?? 0) / QUAD_BYTES
	if (heads && headCount) chunks.heads = packQuads(heads, headCount, (i) => i, [])
	return { ...rest, chunks, headCount }
}

/** The rectangles of one kind and side. */
function slice(mesh: Mesh, group: number): ArrayBuffer {
	const from = mesh.rectCounts.slice(0, group).reduce((a, b) => a + b, 0)
	return mesh.rects.slice(from * RECT_BYTES, (from + mesh.rectCounts[group]) * RECT_BYTES)
}

/** What can be handed over to another thread without a copy. */
export function parts({ chunks, flats }: PackedMesh): ArrayBuffer[] {
	const { rects, quads, heads, boxes, tops, below } = chunks
	return [
		boxes.buffer,
		tops,
		...below,
		...[rects, quads, heads].flatMap((f) => (f ? [f.data.buffer] : [])),
		...(flats ? [flats.buffer] : []),
	] as ArrayBuffer[]
}
