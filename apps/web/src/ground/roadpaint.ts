import '../node-buffer'
import { BTE_PROJECTION } from 'bte-projection'

/** A line in a map tile, in 1/4096 of its width. */
interface Road {
	kind: number
	tunnel: boolean
	ramp: boolean
	points: Int32Array
	box: [number, number, number, number]
}
/** Metres wide, fewest pixels wide, and colour. The same order as KINDS in apps/api/src/roads.ts. */
interface Style {
	wide: number
	least: number
	fill: string
	edge?: boolean
	dash?: number[]
	from: number
}

/** Everything is white, as on a map over photos; the biggest roads are a little warmer. A dark edge keeps them apart from pale ground. */
const WARM = '#fff0c4'
const CREAM = '#fffaec'
const WHITE = '#ffffff'
const EDGE = 'rgba(20, 30, 45, 0.45)'
/** `from`: appears when a pixel of the screen is this many metres, and is at full strength at half of that. Only as many as leave the ground visible. */
const STYLES: Style[] = [
	{ wide: 12, least: 2.2, fill: WARM, edge: true, from: 1100 },
	{ wide: 11, least: 1.9, fill: WARM, edge: true, from: 330 },
	{ wide: 10, least: 1.7, fill: CREAM, edge: true, from: 130 },
	{ wide: 9, least: 1.4, fill: WHITE, edge: true, from: 48 },
	{ wide: 8, least: 1.2, fill: WHITE, edge: true, from: 24 },
	{ wide: 6, least: 1, fill: WHITE, edge: true, from: 14 },
	{ wide: 3.5, least: 0.8, fill: WHITE, from: 5 },
	{ wide: 1.2, least: 0.7, fill: WHITE, dash: [3, 4], from: 2 },
	{ wide: 1.4, least: 0.8, fill: '#c3ccd8', dash: [6, 3], from: 14 },
]
const UNITS = 4096
const TUNNEL = 16
const RAMP = 32
const DEEPEST = 14

const known = new Map<string, Promise<Road[]>>()
function roads(z: number, x: number, y: number): Promise<Road[]> {
	const n = 2 ** z
	const key = `${z}/${((x % n) + n) % n}/${y}`
	let list = known.get(key)
	if (list) return list
	list = (async () => {
		if (y < 0 || y >= n) return []
		const r = await fetch(`/api/roads/${key}`)
		if (!r.ok) throw new Error(`Roads ${key}: ${r.status}`)
		return ((await r.json()) as number[][]).map(([code, ...steps]) => {
			const points = Int32Array.from(steps)
			const box: Road['box'] = [Infinity, Infinity, -Infinity, -Infinity]
			for (let i = 0; i < points.length; i++) {
				if (i > 1) points[i] += points[i - 2]
				box[i & 1] = Math.min(box[i & 1], points[i])
				box[2 + (i & 1)] = Math.max(box[2 + (i & 1)], points[i])
			}
			return { kind: code & 15, tunnel: !!(code & TUNNEL), ramp: !!(code & RAMP), points, box }
		})
	})()
	list.catch(() => known.delete(key))
	known.set(key, list)
	if (known.size > 60) known.delete(known.keys().next().value!)
	return list
}

/** Turns a position on the whole map, in units of a level, into pixels: [a, b, c, d, e, f] as in setTransform. */
type Affine = [number, number, number, number, number, number]

/**
 * Draws every road that touches the picture.
 * @param west, north, east, south what the picture covers, in map tiles of this level
 * @param metres size of a pixel of the picture
 * @param sharp how many of those lie on one pixel of the screen
 */
async function draw(
	g: OffscreenCanvasRenderingContext2D,
	z: number,
	[west, north, east, south]: number[],
	m: Affine,
	metres: number,
	sharp: number,
): Promise<boolean> {
	const jobs: Promise<{ list: Road[]; x: number; y: number }>[] = []
	const margin = 0.01
	for (let y = Math.floor(north - margin); y <= Math.floor(south + margin); y++)
		for (let x = Math.floor(west - margin); x <= Math.floor(east + margin); x++)
			jobs.push(roads(z, x, y).then((list) => ({ list, x, y })))
	const strength = (kind: number) => Math.min(1, 2 - (2 * metres * sharp) / STYLES[kind].from)
	const groups = new Map<number, { road: Road; x: number; y: number }[]>()
	for (const { list, x, y } of await Promise.all(jobs))
		for (const road of list) {
			if (strength(road.kind) <= 0) continue
			if (
				x + road.box[2] / UNITS < west - margin ||
				x + road.box[0] / UNITS > east + margin ||
				y + road.box[3] / UNITS < north - margin ||
				y + road.box[1] / UNITS > south + margin
			)
				continue
			const group = road.kind * 4 + (road.ramp ? 1 : 0) + (road.tunnel ? 2 : 0)
			const members = groups.get(group)
			if (members) members.push({ road, x, y })
			else groups.set(group, [{ road, x, y }])
		}
	if (!groups.size) return false
	// small roads first, so that big ones lie on top; all edges before all surfaces, so that crossings are open
	const order = [...groups.keys()].sort((a, b) => (b >> 2) - (a >> 2) || (a & 3) - (b & 3))
	const paths = new Map(
		order.map((group) => {
			const path = new Path2D()
			for (const {
				road: { points },
				x,
				y,
			} of groups.get(group)!)
				for (let i = 0; i < points.length; i += 2) {
					const u = x + points[i] / UNITS
					const v = y + points[i + 1] / UNITS
					const px = m[0] * u + m[2] * v + m[4]
					const py = m[1] * u + m[3] * v + m[5]
					if (i) path.lineTo(px, py)
					else path.moveTo(px, py)
				}
			return [group, path]
		}),
	)
	g.lineJoin = 'round'
	const width = (group: number) => {
		const s = STYLES[group >> 2]
		return Math.max(s.wide / metres, s.least * sharp) * (group & 1 ? 0.7 : 1)
	}
	for (const edges of [true, false])
		for (const group of order) {
			const s = STYLES[group >> 2]
			const tunnel = !!(group & 2)
			const w = width(group)
			if (edges && (!s.edge || tunnel)) continue
			g.globalAlpha = (tunnel ? 0.35 : 1) * strength(group >> 2)
			// open ends would show as a line across the road where the picture goes on, so edges end flat
			g.lineCap = edges || s.dash ? 'butt' : 'round'
			g.setLineDash(!edges && s.dash ? s.dash.map((d) => d * w * 0.8) : [])
			g.strokeStyle = edges ? EDGE : s.fill
			g.lineWidth = edges ? w + 2 * 0.7 * sharp : w
			g.stroke(paths.get(group)!)
		}
	// the ground shines through, more so from far away
	g.globalAlpha = Math.max(0.72, Math.min(0.94, 0.96 - 0.035 * Math.log2(Math.max(1, metres * sharp))))
	g.globalCompositeOperation = 'destination-in'
	g.fillStyle = '#000000'
	g.setLineDash([])
	g.fillRect(0, 0, g.canvas.width, g.canvas.height)
	g.globalCompositeOperation = 'source-over'
	g.globalAlpha = 1
	return true
}

/** Roads for a map tile of the globe. */
export async function roadImage(z: number, x: number, y: number, size: number): Promise<ImageBitmap> {
	// map tiles are made to be shown twice as large as those of the globe
	const from = Math.min(DEEPEST, Math.max(0, z - 1))
	const scale = 2 ** (from - z)
	const box = [x * scale, y * scale, (x + 1) * scale, (y + 1) * scale]
	const k = size / scale
	const canvas = new OffscreenCanvas(size, size)
	const g = canvas.getContext('2d', { willReadFrequently: true })!
	const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z)))
	const any =
		z > 4 &&
		(await draw(
			g,
			from,
			box,
			[k, 0, 0, k, -box[0] * k, -box[1] * k],
			(40_075_017 * Math.cos(lat)) / 2 ** z / size,
			size / 256,
		))
	// not multiplied by its transparency, and bottom-up, as Cesium expects
	return createImageBitmap(any ? g.getImageData(0, 0, size, size) : new ImageData(1, 1), {
		premultiplyAlpha: 'none',
		imageOrientation: 'flipY',
	})
}

const mercator = (lat: number) => (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2

/**
 * Roads for a square of blocks, or nothing if there are none.
 * @param tops the upward faces of a square with builds, as in Mesh.rects; roads are not painted on roofs
 * @param unit metres per vertical unit
 */
export async function roadSquare(
	x0: number,
	z0: number,
	level: number,
	size: number,
	tops: ArrayBuffer | undefined,
	unit: number,
): Promise<ImageBitmap | null> {
	const CELLS = 128
	const cell = 2 ** level
	const wide = CELLS * cell
	const z = level > 4 ? 12 : level > 3 ? 13 : DEEPEST
	const n = 2 ** z
	const corners: [number, number][] = []
	try {
		for (const [x, y] of [
			[0, 0],
			[wide, 0],
			[0, wide],
			[wide, wide],
		]) {
			const geo = BTE_PROJECTION.toGeo({ x: x0 + x, y: z0 + y })
			const back = BTE_PROJECTION.fromGeo(geo)
			if (Math.abs(back.x - x0 - x) + Math.abs(back.y - z0 - y) > 10) return null
			corners.push([((geo.lon + 180) / 360) * n, mercator(geo.lat) * n])
		}
	} catch {
		return null // the projection has a cut here
	}
	// over such a short distance, both maps differ by a turn and a scale
	const [o, e, s, far] = corners
	const a = (e[0] - o[0] + far[0] - s[0]) / 2
	const b = (e[1] - o[1] + far[1] - s[1]) / 2
	const c = (s[0] - o[0] + far[0] - e[0]) / 2
	const d = (s[1] - o[1] + far[1] - e[1]) / 2
	const mid = [0, 1].map((i) => (o[i] + e[i] + s[i] + far[i]) / 4)
	const det = a * d - b * c
	if (Math.abs(a) + Math.abs(c) > 4) return null
	const m: Affine = [(d / det) * size, (-b / det) * size, (-c / det) * size, (a / det) * size, 0, 0]
	m[4] = size / 2 - m[0] * mid[0] - m[2] * mid[1]
	m[5] = size / 2 - m[1] * mid[0] - m[3] * mid[1]
	const canvas = new OffscreenCanvas(size, size)
	const g = canvas.getContext('2d')!
	// blocks are drawn at a detail where one is about three pixels of the screen
	const us = corners.map((p) => p[0])
	const vs = corners.map((p) => p[1])
	if (
		!(await draw(
			g,
			z,
			[Math.min(...us), Math.min(...vs), Math.max(...us), Math.max(...vs)],
			m,
			wide / size,
			cell / 3 / (wide / size),
		))
	)
		return null

	if (!tops) return canvas.transferToImageBitmap()
	// what stands higher than the lowest place around it is a house or a tree and not a street
	const top = new Float32Array(CELLS * CELLS).fill(NaN)
	const view = new DataView(tops)
	for (let i = 0; i < tops.byteLength; i += 16) {
		const h = (view.getUint16(i, true) / 16) * unit
		const y = view.getUint16(i + 2, true)
		const x = view.getUint8(i + 4)
		const right = Math.min(CELLS - 1, x + view.getUint8(i + 5))
		const bottom = Math.min(CELLS - 1, y + view.getUint8(i + 6))
		for (let r = y; r <= bottom; r++)
			for (let q = x; q <= right; q++) if (!(top[r * CELLS + q] >= h)) top[r * CELLS + q] = h
	}
	const reach = Math.max(1, Math.ceil(4 / cell))
	const limit = 3 + reach * cell * 0.5
	// the lowest around each cell: first along rows, then along columns
	const lowest = (from: Float32Array, step: number, across: number) =>
		from.map((_, i) => {
			const at = across === 1 ? i % CELLS : Math.floor(i / CELLS)
			let low = Infinity
			for (let k = Math.max(-reach, -at); k <= Math.min(reach, CELLS - 1 - at); k++)
				if (from[i + k * step] < low) low = from[i + k * step]
			return low
		})
	const low = lowest(lowest(top, 1, 1), CELLS, 2)
	const k = size / CELLS
	for (let r = 0; r < CELLS; r++)
		for (let q = 0; q < CELLS; q++) {
			let end = q
			while (end < CELLS && top[r * CELLS + end] - low[r * CELLS + end] > limit) end++
			if (end > q) g.clearRect(q * k, r * k, (end - q) * k, k)
			q = end
		}
	return canvas.transferToImageBitmap()
}
