// Makes the ground between the builds out of Minecraft blocks, and unpacks the builds. Runs outside the page's main thread.
import './node-buffer'
import { BTE_PROJECTION } from 'bte-projection'
import { Mosaic, Picture, type Colour } from './far'
import { SHADES, type Style } from './generated'
import { levelQuads, readTile, type Mesh } from './mesh'
import { roadImage, roadSquare } from './roadpaint'
import { buildGround, CELLS, makeLook, noise, smooth, type GroundTile, type Look } from './voxels'

export interface Setup {
	textures: string
	names: string
	columns: number
	overview: string
	/** The file of each group, and its picture from above unless the map was made by an older version. */
	groups: { uri: string; far?: string }[]
}
export type Job =
	| { kind: 'setup'; setup: Setup }
	/** Picture or heights for a map tile of the globe. */
	| { kind: 'image'; x: number; y: number; z: number; style: Style }
	| { kind: 'heights'; x: number; y: number; z: number; samples: number }
	/** Height of the ground at one place. */
	| { kind: 'height'; lon: number; lat: number }
	/** Whether a build team has sent chunks of one place. */
	| { kind: 'chunks'; lon: number; lat: number }
	/** Blocks of a square of ground; x and z are block positions. Plain ground has the shape of the land, but does not look like Minecraft. */
	| { kind: 'ground'; x: number; z: number; level: number; style: Style }
	/** Roads for a map tile of the globe. */
	| { kind: 'roadImage'; x: number; y: number; z: number; size: number }
	/** Roads for a square of blocks; see roadSquare. */
	| { kind: 'roads'; x: number; z: number; level: number; size: number; tops?: ArrayBuffer; unit: number }
	/** What identifies the shape of a cell, by its picture from above. */
	| { kind: 'outline'; uri: string }
	/** A converted tile. */
	| { kind: 'tile'; url: string }
	/** The pictures of a tile's heads. */
	| { kind: 'heads'; url: string }
export interface Results {
	setup: null
	image: ImageBitmap
	heights: Float32Array
	height: number
	chunks: boolean
	ground: GroundTile | null
	outline: string | null
	roadImage: ImageBitmap
	roads: ImageBitmap | null
	tile: Mesh
	heads: ArrayBuffer
}
export type Reply = { id: number; result?: Results[Job['kind']]; error?: string }

const SIZE = 256
/** Deepest map tiles with heights and land cover. */
const DEEPEST = 13
/** Near the camera, the globe is lowered so that it never shows through the blocks that are drawn on top of it. */
const SINK = 40
const SINK_LEVEL = 12
const SMOOTH_LEVEL = 13
const CELL = 4096
const TILE = 128
const MAP = CELL / 8
const GROUP = CELL * 32
const VIEW = 16
const PART = CELL * 8
const OVERVIEW = 128
/** Up to these levels, builds come from the picture of the whole planet, of groups, from the small pictures of cells, and from those of parts of groups. Deeper ones use the pictures of cells. */
const PLANET_LEVEL = 5
const GROUP_LEVEL = 7
const VIEW_LEVEL = 8
const PART_LEVEL = 10

// ---------------------------------------------------------------- sources

function remember<T>(limit: number, load: (key: string) => Promise<T>) {
	const known = new Map<string, Promise<T>>()
	return (key: string) => {
		let value = known.get(key)
		if (!value) {
			value = load(key)
			value.catch(() => known.delete(key))
			known.set(key, value)
			if (known.size > limit) known.delete(known.keys().next().value!)
		}
		return value
	}
}

async function get(url: string) {
	const r = await fetch(url)
	if (!r.ok) throw new Error(`${url}: ${r.status}`)
	return r
}

async function pixels(from: string | Response) {
	const image = await createImageBitmap(await (typeof from === 'string' ? await get(from) : from).blob(), {
		colorSpaceConversion: 'none',
		premultiplyAlpha: 'none',
	})
	const context = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true })!
	context.drawImage(image, 0, 0)
	return context.getImageData(0, 0, image.width, image.height)
}

/** Heights in metres and land cover classes of one map tile. apps/api/src/ground.ts describes the file. */
interface Land {
	heights: Float32Array
	cover: Uint8Array
}
const land = remember(60, async (key): Promise<Land> => {
	const file = await (await get(`/land/${key}`)).arrayBuffer()
	const n = SIZE * SIZE
	const bytes = new Uint8Array(file)
	const step = new DataView(file).getFloat32(0, true)
	const steps = new Int32Array(n)
	const heights = new Float32Array(n)
	for (let i = 0; i < n; i++) {
		const v = (bytes[4 + i] << 8) | bytes[4 + n + i]
		const x = i & 255
		const guess =
			i < SIZE
				? x
					? steps[i - 1]
					: 0
				: x
					? steps[i - 1] + steps[i - SIZE] - steps[i - SIZE - 1]
					: steps[i - SIZE]
		steps[i] = (guess + ((v >> 1) ^ -(v & 1))) & 65535
		heights[i] = steps[i] * step - 500
	}
	return { heights, cover: bytes.subarray(4 + 2 * n) }
})

/** Finds the source tile for a tile that may be deeper than the source goes. */
function source(z: number, x: number, y: number, deepest = DEEPEST) {
	const shift = Math.max(0, z - deepest)
	const n = 2 ** shift
	return {
		key: `${z - shift}/${x >> shift}/${y >> shift}`,
		scale: 1 / n,
		left: ((x % n) / n) * SIZE,
		top: ((y % n) / n) * SIZE,
	}
}

// ---------------------------------------------------------------- converted worlds

/** Corner on the BTE grid, and what its group tells about it. */
interface Cell {
	x: number
	z: number
	map: string
	view: Uint8Array
	footprint: Uint8Array
}
const square = (x: number, z: number, size: number) => `${Math.floor(x / size)},${Math.floor(z / size)}`

/** Finds cells by position. Worlds may be shifted by any distance, so a cell is listed under every square it touches. */
class Cells {
	private readonly squares = new Map<string, Cell[]>()

	constructor(list: Iterable<Cell>) {
		for (const c of list)
			for (const key of new Set([
				square(c.x, c.z, CELL),
				square(c.x + CELL - 1, c.z, CELL),
				square(c.x, c.z + CELL - 1, CELL),
				square(c.x + CELL - 1, c.z + CELL - 1, CELL),
			])) {
				const known = this.squares.get(key)
				if (known) known.push(c)
				else this.squares.set(key, [c])
			}
	}

	/** Tests for the cells that touch a square, as they look in tiles of a level of detail. */
	async around(
		x: number,
		z: number,
		size: number,
		level: number,
	): Promise<{ covers: (x: number, z: number) => boolean }[]> {
		const near = new Set<Cell>()
		for (const list of this.squares.values())
			for (const c of list) if (c.x < x + size && c.x + CELL > x && c.z < z + size && c.z + CELL > z) near.add(c)
		return Promise.all(
			[...near].map(async ({ x: left, z: top, footprint, map }) => {
				const shape = await shapeOf(map)
				const coarser = Math.max(0, level - 3)
				const exact = shape?.[coarser]
				return {
					covers(bx: number, bz: number) {
						const dx = bx - left
						const dz = bz - top
						if (dx < 0 || dz < 0 || dx >= CELL || dz >= CELL) return false
						const i = (dz >> 7) * 32 + (dx >> 7)
						if (!((footprint[i >> 3] >> (i & 7)) & 1)) return false
						return !exact || exact[(dz >> (3 + coarser)) * (MAP >> coarser) + (dx >> (3 + coarser))] === 1
					},
				}
			}),
		)
	}

	/** The cells with converted chunks near this block. */
	*at(x: number, z: number) {
		for (const c of this.squares.get(square(x, z, CELL)) ?? []) {
			const dx = x - c.x
			const dz = z - c.z
			if (dx < 0 || dz < 0 || dx >= CELL || dz >= CELL) continue
			const i = Math.floor(dz / TILE) * 32 + Math.floor(dx / TILE)
			if ((c.footprint[i >> 3] >> (i & 7)) & 1) yield c
		}
	}
}
/** What a group's file tells: its cells, and the pictures of its parts unless the map was made by an older version. */
interface Members {
	cells: Cells
	list: Cell[]
	parts?: { x: number; z: number; uri: string }[]
}
const NOTHING: Members = { cells: new Cells([]), list: [] }

let overview = new Mosaic([])
/** Address of each group's file, by its square. */
let groups = new Map<string, string>()
/** Address of each group's picture from above. */
let fars = new Map<string, string>()

const bytes = (base64: string) => Uint8Array.from(atob(base64), (s) => s.charCodeAt(0))
const readGroup = remember(100, async (uri): Promise<Members> => {
	const r = await fetch(`/tiles/${uri}`)
	if (r.status === 404) return NOTHING // replaced long ago; the next redraw uses the new one
	if (!r.ok) throw new Error(`${uri}: ${r.status}`)
	const { cells, parts } = (await r.json()) as {
		cells: { map: string; origin: [number, number]; view: string; footprint: string }[]
		parts?: [number, number, string][]
	}
	const list = cells.map((c) => ({
		x: c.origin[0],
		z: c.origin[1],
		map: c.map,
		view: bytes(c.view),
		footprint: bytes(c.footprint),
	}))
	return { cells: new Cells(list), list, parts: parts?.map(([x, z, uri]) => ({ x, z, uri })) }
})
const topView = remember(48, async (uri) => pixels(`/tiles/${uri}`))
const partView = remember(24, async (uri) => pixels(`/tiles/${uri}`))
const groupView = remember(200, async (uri) => pixels(`/tiles/${uri}`))

/**
 * Where a cell has blocks: 1 for each pixel of its picture from above, which are smaller than chunks. Worlds end at chunks, in the middle of tiles.
 * Then the same for squares twice and four times that size, by the rule for coarser tiles in CellGrid.half: at least half must be there.
 */
const shapeOf = remember(100, async (uri): Promise<Uint8Array[] | undefined> => {
	const r = await fetch(`/tiles/${uri}`)
	if (r.status === 404) return undefined // replaced long ago; the tiles have to do until the next redraw
	if (!r.ok) throw new Error(`${uri}: ${r.status}`)
	const image = await pixels(r)
	const shapes = [new Uint8Array(MAP * MAP)]
	for (let i = 0; i < MAP * MAP; i++) shapes[0][i] = image.data[i * 4 + 3] ? 1 : 0
	for (let size = MAP / 2; size >= MAP / 4; size /= 2) {
		const fine = shapes.at(-1)!
		const coarse = new Uint8Array(size * size)
		for (let z = 0; z < size; z++)
			for (let x = 0; x < size; x++) {
				const i = z * 4 * size + x * 2
				coarse[z * size + x] = +(fine[i] + fine[i + 1] + fine[i + size * 2] + fine[i + size * 2 + 1] >= 2)
			}
		shapes.push(coarse)
	}
	return shapes
})

/** A short text that changes with the shape of a cell, but not with what is built inside it. */
async function outline(uri: string): Promise<string | null> {
	const shape = await shapeOf(uri)
	if (!shape) return null
	return String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', shape[0] as BufferSource)))
}

/** The file has a colour for every cell. They are put together into pictures, because there can be very many. */
async function readOverview(uri: string) {
	const data = new DataView(await (await get(`/tiles/${uri}`)).arrayBuffer())
	const pictures = new Map<string, Picture>()
	const size = CELL * OVERVIEW
	for (let i = 0; i < data.byteLength; i += 12)
		if (data.getUint8(i + 11)) {
			const x = data.getInt32(i, true)
			const z = data.getInt32(i + 4, true)
			const key = square(x, z, size)
			let p = pictures.get(key)
			if (!p)
				pictures.set(
					key,
					(p = new Picture(
						Math.floor(x / size) * size,
						Math.floor(z / size) * size,
						new Uint8Array(OVERVIEW * OVERVIEW * 4),
						OVERVIEW,
						OVERVIEW,
						CELL,
					)),
				)
			const { data: out } = p.level(0)
			const at = (Math.floor((z - p.z) / CELL) * OVERVIEW + Math.floor((x - p.x) / CELL)) * 4
			if (out[at + 3] < data.getUint8(i + 11)) for (let k = 0; k < 4; k++) out[at + k] = data.getUint8(i + 8 + k)
		}
	return new Mosaic([...pictures.values()])
}

async function hasChunks(lon: number, lat: number): Promise<boolean> {
	let at
	try {
		at = BTE_PROJECTION.fromGeo({ lon, lat })
	} catch {
		return false
	}
	const near = new Set(
		[-CELL, 0, CELL].flatMap((dx) => [-CELL, 0, CELL].map((dz) => square(at.x + dx, at.y + dz, GROUP))),
	)
	const found = await Promise.all(
		[...near].filter((key) => groups.has(key)).map((key) => readGroup(groups.get(key)!)),
	)
	return (await Promise.all(found.map((g) => g.cells.around(at.x, at.y, 1, 0))))
		.flat()
		.some((c) => c.covers(at.x, at.y))
}

/** The builds that a map tile can show, in the scale that fits it. */
async function buildsIn(z: number, locate: ReturnType<typeof blockGrid>): Promise<Mosaic> {
	if (z <= PLANET_LEVEL || (z <= GROUP_LEVEL && !fars.size)) return overview
	/** The squares of this size that the tile touches: looks around each point of a grid, at least as far as the next one. */
	const touched = (size: number) => {
		const at = new Float64Array(2)
		const reach = Math.max(CELL, 40075017 / 2 ** z / GRID)
		const out = new Set<string>()
		for (let r = 0; r <= GRID; r++)
			for (let c = 0; c <= GRID; c++)
				if (locate(r / GRID, c / GRID, at))
					for (let dx = -1; dx <= 1; dx++)
						for (let dz = -1; dz <= 1; dz++) out.add(square(at[0] + dx * reach, at[1] + dz * reach, size))
		return out
	}
	if (!groups.size) return new Mosaic([])
	const wanted = [...touched(GROUP)].filter((key) => groups.has(key))
	const picture = (x: number, z: number, { data, width, height }: ImageData, unit: number) =>
		new Picture(x, z, data, width, height, unit)
	if (z <= GROUP_LEVEL)
		return new Mosaic(
			await Promise.all(
				wanted
					.filter((key) => fars.has(key))
					.map(async (key) => {
						const [x, z] = key.split(',').map(Number)
						return picture(x * GROUP, z * GROUP, await groupView(fars.get(key)!), 1024)
					}),
			),
		)
	const found = await Promise.all(wanted.map((key) => readGroup(groups.get(key)!)))
	if (z > PART_LEVEL) {
		const at = new Float64Array(2)
		const present = new Set<Cell>()
		for (let r = 0; r < SIZE; r += 4)
			for (let c = 0; c < SIZE; c += 4)
				if (locate((c + 0.5) / SIZE, (r + 0.5) / SIZE, at))
					for (const g of found) for (const cell of g.cells.at(at[0], at[1])) present.add(cell)
		return new Mosaic(
			await Promise.all([...present].map(async (c) => picture(c.x, c.z, await topView(c.map), CELL / MAP))),
		)
	}
	if (z > VIEW_LEVEL && found.every((g) => g.parts)) {
		const near = touched(PART)
		return new Mosaic(
			await Promise.all(
				found
					.flatMap((g) => g.parts!)
					.filter((p) => near.has(square(p.x, p.z, PART)))
					.map(async (p) => picture(p.x, p.z, await partView(p.uri), 64)),
			),
		)
	}
	return new Mosaic(
		found
			.flatMap((g) => g.list)
			.map((c) => {
				const data = new Uint8Array(VIEW * VIEW * 4)
				for (let i = 0; i < VIEW * VIEW; i++)
					if (c.view[i * 3]) data.set([c.view[i * 3], c.view[i * 3 + 1], c.view[i * 3 + 2], 255], i * 4)
				return new Picture(c.x, c.z, data, VIEW, VIEW, CELL / VIEW)
			}),
	)
}

// ---------------------------------------------------------------- position

const lonOf = (z: number, x: number) => (x / 2 ** z) * 360 - 180
const latOf = (z: number, y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI

const GRID = 8
/**
 * Block position inside a map tile. Projecting every pixel would be slow, so an 8 x 8 grid is projected and
 * filled in between; the error is below a tenth of a block wherever single blocks can be seen.
 */
function blockGrid(z: number, x: number, y: number) {
	const px = new Float64Array((GRID + 1) ** 2)
	const pz = new Float64Array((GRID + 1) ** 2)
	for (let r = 0; r <= GRID; r++)
		for (let c = 0; c <= GRID; c++) {
			const i = r * (GRID + 1) + c
			try {
				const p = BTE_PROJECTION.fromGeo({ lon: lonOf(z, x + c / GRID), lat: latOf(z, y + r / GRID) })
				px[i] = p.x
				pz[i] = p.y
			} catch {
				px[i] = pz[i] = NaN
			}
		}
	const spacing = (40075017 / 2 ** z / GRID) * 3
	return (fx: number, fy: number, out: Float64Array) => {
		const c = Math.min(GRID - 1, Math.floor(fx * GRID))
		const r = Math.min(GRID - 1, Math.floor(fy * GRID))
		const u = fx * GRID - c
		const v = fy * GRID - r
		const i = r * (GRID + 1) + c
		const j = i + GRID + 1
		// the projection cuts the planet into pieces; never fill in across a cut
		if (
			!(
				Math.abs(px[i] - px[j + 1]) +
					Math.abs(pz[i] - pz[j + 1]) +
					Math.abs(px[i + 1] - px[j]) +
					Math.abs(pz[i + 1] - pz[j]) <
				spacing * 2
			)
		)
			return false
		out[0] = (px[i] * (1 - u) + px[i + 1] * u) * (1 - v) + (px[j] * (1 - u) + px[j + 1] * u) * v
		out[1] = (pz[i] * (1 - u) + pz[i + 1] * u) * (1 - v) + (pz[j] * (1 - u) + pz[j + 1] * u) * v
		return true
	}
}

// ---------------------------------------------------------------- blocks

const TREES = 10
const SHRUBS = 20
const GRASS = 30
const CROPS = 40
const BUILT = 50
const BARE = 60
const SNOW = 70
const WATER = 80
const WETLAND = 90
const MANGROVES = 95
const MOSS = 100
const COVERS = {
	[TREES]: 'trees',
	[SHRUBS]: 'shrubs',
	[GRASS]: 'grass',
	[CROPS]: 'crops',
	[BUILT]: 'built',
	[BARE]: 'bare',
	[SNOW]: 'snow',
	[WATER]: 'water',
	[WETLAND]: 'wetland',
	[MANGROVES]: 'mangroves',
	[MOSS]: 'moss',
}
/** Waters whose surface lies below sea level: west, south, east, north, height. */
const LOW_WATERS = [
	[46, 36, 55, 48, -28],
	[35.3, 31, 35.7, 31.9, -430],
	[35.4, 32.6, 35.7, 33, -211],
	[-116.3, 33, -115.5, 33.7, -70],
	[42.3, 11.5, 42.6, 11.8, -155],
	[88.9, 42.5, 89.6, 42.8, -154],
]

/** Real heights on land, a flat surface on water. */
function surface(height: number, cover: number, lon: number, lat: number) {
	const water = cover === WATER || cover === 0
	if (height >= 0 || !water) return height
	for (const [w, s, e, n, level] of LOW_WATERS) if (lon > w && lon < e && lat > s && lat < n) return level
	return 0
}

interface Textures {
	/** Average colour of each texture. */
	average: Promise<Uint32Array>
	index: Record<string, number>
	solid: number[]
	grass: number[]
	foliage: number[]
}
let textures: Textures | undefined

function block(name: string, tint = 0xffffff): Look {
	const i = textures!.index[name] ?? textures!.index['stone'] ?? 0
	return makeLook(textures!.solid[i] ?? 0, tint)
}

/** Minecraft's cold, normal and warm water, blended so that the sea has no visible climate borders. */
function waterTint(heat: number) {
	const [a, b, f] =
		heat < 0.6
			? ([[0x3d, 0x57, 0xd6], [0x3f, 0x76, 0xe4], heat / 0.6] as const)
			: ([[0x3f, 0x76, 0xe4], [0x44, 0xaf, 0xf5], (heat - 0.6) / 0.4] as const)
	return a.reduce((rgb, v, i) => (rgb << 8) | Math.round(v + (b[i] - v) * f), 0)
}

/** Every block the ground can consist of, for one climate. */
function makePalette(heat: number) {
	const t = textures!
	const biome = (map: number[], rain: number) =>
		map.length ? map[Math.floor((1 - rain * heat) * 31.99) * 32 + Math.floor((1 - heat) * 31.99)] : 0x79c05a
	const lush = block('grass_block_top', biome(t.grass, 0.6))
	const dry = block('grass_block_top', biome(t.grass, 0.25))
	const leafTint = biome(t.foliage, 0.6)
	const leaves =
		heat < 0.4
			? [block('spruce_leaves', 0x619961), block('spruce_leaves', 0x619961), block('birch_leaves', 0x80a755)]
			: heat > 0.95
				? [block('jungle_leaves', leafTint), block('jungle_leaves', leafTint), block('oak_leaves', leafTint)]
				: [block('oak_leaves', leafTint), block('dark_oak_leaves', leafTint), block('birch_leaves', 0x80a755)]
	const under = {
		dirt: block('dirt'),
		grass: block('grass_block_side'),
		trunk: block(heat < 0.4 ? 'spruce_log' : 'oak_log'),
		plant: makeLook(t.index['short_grass'] ?? 0, biome(t.grass, 0.6)),
	}
	return {
		lush,
		dry,
		leaves,
		under,
		moss: block('moss_block'),
		dirt: block('coarse_dirt'),
		podzol: block('podzol_top'),
		farmland: block('farmland_moist'),
		hay: block('hay_block_top'),
		paving: block('andesite'),
		path: block('gravel'),
		sand: block('sand'),
		redSand: block('red_sand'),
		stone: block('stone'),
		gravel: block('gravel'),
		snow: block('snow'),
		ice: block('packed_ice'),
		water: block('water_still', waterTint(heat)),
		mud: block('mud'),
		mangrove: block('mangrove_leaves', 0x92c648),
	}
}
const palettes = new Map<number, ReturnType<typeof makePalette>>()

/** Warmth from 0 (polar) to 1 (tropical), like Minecraft's biome temperature. */
const heatAt = (lat: number, height: number) =>
	Math.max(0, Math.min(1, (28 - 0.0075 * lat * lat - 0.0065 * Math.max(0, height) + 5) / 30))

function paletteAt(heat: number) {
	const step = Math.round(heat * 40)
	let p = palettes.get(step)
	if (!p) palettes.set(step, (p = makePalette(step / 40)))
	return p
}

/** Whether the trees of a forest leave a gap here. */
const gap = (x: number, z: number) => smooth(x / 9, z / 9) < 0.22

/**
 * Chooses the block for a land cover class. Everything changes in patches, because single blocks that differ look like noise from a distance.
 * @param x, z  block position, used for patterns
 * @param slope height difference per block
 * @param grain how much larger than usual the patterns are; far away, small ones would only flicker
 */
function choose(
	p: ReturnType<typeof makePalette>,
	cover: number,
	heat: number,
	height: number,
	slope: number,
	x: number,
	z: number,
	grain = 1,
): Look {
	// from space there are no patches, only the main colour of each landscape
	const space = grain === Infinity
	const patch = space ? 0.6 : smooth(x / 23 / grain, z / 23 / grain)
	if (slope > 1 && cover !== WATER && cover !== BUILT && cover !== TREES)
		return cover === SNOW && patch < 0.5 ? p.snow : p.stone
	switch (cover) {
		case TREES:
			return heat < 0.4 && patch < 0.4 ? p.podzol : p.lush
		case SHRUBS:
			return patch > 0.72 ? p.moss : patch < 0.2 ? p.dirt : p.dry
		case GRASS:
			return patch < 0.12 ? p.dry : p.lush
		case CROPS: {
			if (space) return p.dry
			// fields: long rectangles with different crops
			const f = noise(Math.floor(x / 90), Math.floor(z / 60))
			return f < 0.2 ? p.farmland : f < 0.35 ? p.hay : f < 0.55 ? p.moss : f < 0.75 ? p.dry : p.lush
		}
		// towns that nobody has built yet: plain ground, ready to be built on
		case BUILT:
			return patch < 0.2 ? p.paving : patch < 0.3 ? p.path : p.lush
		case BARE:
			return heat > 0.62
				? patch > 0.9
					? p.redSand
					: p.sand
				: height < 6
					? p.sand
					: patch < 0.3
						? p.gravel
						: p.stone
		case SNOW:
			return patch < 0.08 ? p.ice : p.snow
		case WETLAND:
			return patch < 0.3 ? p.water : patch < 0.45 ? p.mud : p.lush
		case MANGROVES:
			return patch < 0.25 ? p.water : patch < 0.4 ? p.mud : p.mangrove
		case MOSS:
			return patch < 0.4 ? p.stone : p.moss
		default:
			return p.water
	}
}

/** What the ground looks like on the paper map, by land cover. */
let shades: Record<number, Look> = {}

/** Land cover where the map has none: the sea, the far north and small islands. */
const known = (cover: number, height: number, lat: number) =>
	cover || (height <= 0 ? WATER : Math.abs(lat) > 60 ? SNOW : height < 3 ? BARE : GRASS)

let texturesUri = ''
/** Done when everything is known that drawing needs. */
let prepared: Promise<void> = new Promise(() => {})
async function setup(s: Setup) {
	const [colors] = await Promise.all([readOverview(s.overview), texturesUri === s.textures || readTextures(s)])
	texturesUri = s.textures
	overview = colors
	const keys = s.groups.map((g) => [/groups\/(-?\d+)_(-?\d+)\./.exec(g.uri)!.slice(1).join(), g] as const)
	groups = new Map(keys.map(([key, g]) => [key, g.uri]))
	fars = new Map(keys.flatMap(([key, g]) => (g.far ? [[key, g.far]] : [])))
}

async function readTextures(s: Setup) {
	const names = await get(`/tiles/${s.names}`).then((r) => r.json())
	let average: Promise<Uint32Array> | undefined
	textures = {
		...names,
		get average() {
			return (average ??= averages(s))
		},
	}
	palettes.clear()
	shades = Object.fromEntries(Object.entries(COVERS).map(([cover, name]) => [cover, block('snow', SHADES[name])]))
}

/** Only pictures need these, which come last. */
async function averages(s: Setup) {
	const image = await pixels(`/tiles/${s.textures}`)
	const atlas = new Uint32Array(image.data.buffer)
	const average = new Uint32Array((image.height / 16) * s.columns)
	for (let i = 0; i < average.length; i++) {
		let r = 0
		let g = 0
		let b = 0
		for (let k = 0; k < 256; k++) {
			const c = atlas[(Math.floor(i / s.columns) * 16 + (k >> 4)) * image.width + (i % s.columns) * 16 + (k & 15)]
			r += c & 255
			g += (c >> 8) & 255
			b += (c >> 16) & 255
		}
		average[i] = (r >> 8) | ((g >> 8) << 8) | ((b >> 8) << 16)
	}
	return average
}

// ---------------------------------------------------------------- output

async function heights(z: number, x: number, y: number, samples: number): Promise<Float32Array> {
	const s = source(z, x, y)
	const { heights: h, cover } = await land(s.key)
	const out = new Float32Array(samples * samples)
	for (let r = 0; r < samples; r++)
		for (let c = 0; c < samples; c++) {
			const fx = c / (samples - 1)
			const fy = r / (samples - 1)
			const px = s.left + fx * s.scale * SIZE
			const py = s.top + fy * s.scale * SIZE
			out[r * samples + c] = surface(
				sample(h, px, py),
				cover[Math.min(255, Math.floor(py)) * SIZE + Math.min(255, Math.floor(px))],
				lonOf(z, x + fx),
				latOf(z, y + fy),
			)
		}
	if (z < SINK_LEVEL) return out
	if (z < SMOOTH_LEVEL) return out.map((v) => v - SINK)
	// the lowest point around, so that no ridge between two samples sticks out of the blocks
	return out.map((_, i) => {
		let low = Infinity
		for (
			let r = Math.max(0, Math.floor(i / samples) - 1);
			r <= Math.min(samples - 1, Math.floor(i / samples) + 1);
			r++
		)
			for (let c = Math.max(0, (i % samples) - 1); c <= Math.min(samples - 1, (i % samples) + 1); c++)
				low = Math.min(low, out[r * samples + c])
		return low - SINK
	})
}

async function heightAt(lon: number, lat: number): Promise<number> {
	const z = 12
	const gx = ((lon + 180) / 360) * 2 ** z
	const gy = mercator(lat) * 2 ** z
	const x = Math.floor(gx)
	const y = Math.floor(gy)
	if (y < 0 || y >= 2 ** z) return 0 // next to the poles
	const { heights: h, cover } = await land(`${z}/${x}/${y}`)
	const px = (gx - x) * SIZE
	const py = (gy - y) * SIZE
	return surface(sample(h, px, py), cover[Math.floor(py) * SIZE + Math.floor(px)], lon, lat)
}

/** Position from north to south on the map, from 0 to 1. */
const mercator = (lat: number) => (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2

/** A square of ground as blocks, with holes where the builds are. */
async function ground(x0: number, z0: number, level: number, style: Style): Promise<GroundTile | null> {
	const cell = 2 ** level
	const size = CELLS * cell
	const z = level > 3 ? DEEPEST - 1 : DEEPEST
	const scale = 2 ** z * SIZE
	const margin = 6 * cell
	// positions on the map: some are exact, the ones between are filled in
	const G = 8
	const step = (size + 2 * margin) / G
	const grid = new Float64Array((G + 1) ** 2 * 3)
	let west = Infinity
	let east = -Infinity
	let north = Infinity
	let south = -Infinity
	for (let r = 0; r <= G; r++)
		for (let c = 0; c <= G; c++) {
			const i = (r * (G + 1) + c) * 3
			const x = x0 - margin + c * step
			const y = z0 - margin + r * step
			let geo
			try {
				geo = BTE_PROJECTION.toGeo({ x, y })
				const back = BTE_PROJECTION.fromGeo(geo)
				if (Math.abs(back.x - x) + Math.abs(back.y - y) > 10) return null
			} catch {
				return null // the projection has a cut here
			}
			grid[i] = ((geo.lon + 180) / 360) * scale
			grid[i + 1] = mercator(geo.lat) * scale
			grid[i + 2] = geo.lat
			west = Math.min(west, grid[i])
			east = Math.max(east, grid[i])
			north = Math.min(north, grid[i + 1])
			south = Math.max(south, grid[i + 1])
		}
	if (!(east - west < 4 * SIZE && south - north < 4 * SIZE) || north < 8 || south > scale - 8) return null

	// the part of the map that is needed, from as many files as it takes
	const reach = 6
	const left = Math.floor(west) - reach
	const top = Math.floor(north) - reach
	const width = Math.ceil(east) + reach - left
	const height = Math.ceil(south) + reach - top
	const h = new Float32Array(width * height)
	const covers = new Uint8Array(width * height)
	const jobs: Promise<void>[] = []
	for (let ty = top >> 8; ty <= (top + height - 1) >> 8; ty++)
		for (let tx = left >> 8; tx <= (left + width - 1) >> 8; tx++)
			jobs.push(
				land(`${z}/${(tx + 2 ** z) % 2 ** z}/${ty}`).then((t) => {
					for (let y = Math.max(top, ty * SIZE); y < Math.min(top + height, (ty + 1) * SIZE); y++) {
						const a = Math.max(left, tx * SIZE)
						const b = Math.min(left + width, (tx + 1) * SIZE)
						const from = (y - ty * SIZE) * SIZE + a - tx * SIZE
						const to = (y - top) * width + a - left
						h.set(t.heights.subarray(from, from + b - a), to)
						covers.set(t.cover.subarray(from, from + b - a), to)
					}
				}),
			)
	const near = new Set<string>()
	for (let x = x0 - margin - CELL; x <= x0 + size + margin + CELL; x += CELL)
		for (let y = z0 - margin - CELL; y <= z0 + size + margin + CELL; y += CELL) near.add(square(x, y, GROUP))
	const [found] = await Promise.all([
		Promise.all([...near].filter((key) => groups.has(key)).map((key) => readGroup(groups.get(key)!))),
		...jobs,
	])
	// only the ones that touch this square, because every column looks through them
	const cells = (
		await Promise.all(found.map((g) => g.cells.around(x0 - margin, z0 - margin, size + 2 * margin, level)))
	).flat()

	// lakes and rivers are smooth, although the measured heights are not
	const calm = new Float32Array(h)
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const i = y * width + x
			if (covers[i] !== WATER) continue
			let sum = 0
			let n = 0
			for (let v = Math.max(0, y - 3); v <= Math.min(height - 1, y + 3); v++)
				for (let u = Math.max(0, x - 3); u <= Math.min(width - 1, x + 3); u++)
					if (covers[v * width + u] === WATER) {
						sum += h[v * width + u]
						n++
					}
			calm[i] = sum / n - 1
		}
	const at = (px: number, py: number) => {
		const u = px - 0.5
		const v = py - 0.5
		const c = Math.floor(u)
		const r = Math.floor(v)
		const a = u - c
		const b = v - r
		const i = r * width + c
		return (
			(calm[i] * (1 - a) + calm[i + 1] * a) * (1 - b) + (calm[i + width] * (1 - a) + calm[i + width + 1] * a) * b
		)
	}
	const metres = (40075017 / scale) * Math.cos((grid[((G / 2) * (G + 1) + G / 2) * 3 + 2] * Math.PI) / 180)
	const pixel = Math.max(1, cell / metres)
	const natural = style === 'natural'
	const grain = Math.max(1, cell / 4)
	const fine = level < 3 ? 2 : 0
	const lights = level < 3 ? 16 : 8
	const lon = (px: number) => ((px + left) / scale) * 360 - 180

	/** Land cover at a pixel. Far away, a single different spot takes the look of its surroundings. */
	const coverAt = (px: number, py: number) => {
		const at = (dx: number, dy: number) => covers[Math.floor(py + dy) * width + Math.floor(px + dx)]
		const own = at(0, 0)
		if (level < 3) return own
		const s = pixel
		const [a, b, c, d] = [at(-s, 0), at(s, 0), at(0, -s), at(0, s)]
		return (a === b && (a === c || a === d)) || (a === c && a === d) ? a : b === c && b === d ? b : own
	}

	return buildGround(x0, z0, level, (x, y, out) => {
		for (const c of cells) if (c.covers(x, y)) return false
		const fx = (x - x0 + margin) / step
		const fy = (y - z0 + margin) / step
		const c = Math.min(G - 1, Math.floor(fx))
		const r = Math.min(G - 1, Math.floor(fy))
		const a = fx - c
		const b = fy - r
		const i = (r * (G + 1) + c) * 3
		const j = i + (G + 1) * 3
		const mix = (k: number) =>
			(grid[i + k] * (1 - a) + grid[i + 3 + k] * a) * (1 - b) + (grid[j + k] * (1 - a) + grid[j + 3 + k] * a) * b
		const px = mix(0) - left
		const py = mix(1) - top
		const lat = mix(2)
		// rough up the straight 10 m edges of the land cover
		let raw = coverAt(px, py)
		if (
			fine &&
			(coverAt(px - fine / 2, py - fine / 2) !== raw ||
				coverAt(px + fine / 2, py - fine / 2) !== raw ||
				coverAt(px - fine / 2, py + fine / 2) !== raw ||
				coverAt(px + fine / 2, py + fine / 2) !== raw)
		)
			raw = coverAt(px + (smooth(x / 9, y / 9) - 0.5) * fine, py + (smooth(y / 9 + 99, x / 9) - 0.5) * fine)
		const metresUp = at(px, py)
		const e = at(px + pixel, py) - metresUp
		const s = at(px, py + pixel) - metresUp
		const reach = metres * pixel
		const cover = known(raw, metresUp, lat)
		const wet = cover === WATER
		// hills are lit from the north-west, in steps so that faces can still be merged
		const light = wet ? 1 : Math.round(Math.max(0.7, Math.min(1.12, 1 + ((e + s) / reach) * 0.5)) * lights) / lights
		out.height = surface(metresUp, cover, lon(px), lat)
		out.light = light
		if (!natural) {
			out.top = out.side = out.below = out.trunk = shades[cover]
			out.water = wet
			out.tree = out.plant = undefined // they would look built
			return true
		}
		const heat = heatAt(lat, metresUp)
		const p = paletteAt(heat)
		const slope = wet ? 0 : Math.hypot(e, s) / reach
		const block = choose(p, cover, heat, metresUp, slope, x, y, grain)
		const green = block === p.lush || block === p.dry || block === p.podzol
		out.top = block
		out.water = block === p.water
		out.side = green && level < 2 ? p.under.grass : block
		out.below = green && level < 2 ? p.under.dirt : block
		out.tree =
			cover === TREES && (level > 2 || !gap(x, y)) && slope < 1.6
				? p.leaves[Math.floor(smooth(x / 40 / grain, y / 40 / grain) * 2.99)]
				: undefined
		out.trunk = p.under.trunk
		out.plant =
			!level && green && slope < 0.8 && noise(Math.floor(x) + 7, Math.floor(y)) < 0.05 * smooth(x / 15, y / 15)
				? p.under.plant
				: undefined
		return true
	})
}

/** Height between pixels. */
function sample(h: Float32Array, x: number, y: number) {
	const u = Math.max(0, Math.min(255, x - 0.5))
	const v = Math.max(0, Math.min(255, y - 0.5))
	const c = Math.min(254, Math.floor(u))
	const r = Math.min(254, Math.floor(v))
	const a = u - c
	const b = v - r
	const i = r * SIZE + c
	return (h[i] * (1 - a) + h[i + 1] * a) * (1 - b) + (h[i + SIZE] * (1 - a) + h[i + SIZE + 1] * a) * b
}

async function image(z: number, x: number, y: number, style: Style): Promise<ImageBitmap> {
	const k = source(z, x, y)
	const average = await textures!.average
	const locate = blockGrid(z, x, y)
	const at = new Float64Array(2)
	const [{ heights: elevations, cover: covers }, builds] = await Promise.all([land(k.key), buildsIn(z, locate)])
	const data = new ImageData(SIZE, SIZE)
	const out = new Uint32Array(data.data.buffer)
	const metres = (40075017 / 2 ** z / SIZE) * Math.cos((latOf(z, y + 0.5) * Math.PI) / 180)

	const built: Colour = [0, 0, 0, 0]
	for (let r = 0; r < SIZE; r++) {
		const lat = latOf(z, y + (r + 0.5) / SIZE)
		for (let c = 0; c < SIZE; c++) {
			const i = r * SIZE + c
			const inside = locate((c + 0.5) / SIZE, (r + 0.5) / SIZE, at)
			const wx = inside ? at[0] : (x * SIZE + c) * metres
			const wz = inside ? at[1] : (y * SIZE + r) * metres
			// a build that covers only a little of a pixel should not vanish, so it counts for more
			const share = inside && builds.at(wx, wz, metres, built) ? Math.sqrt(built[3]) : 0
			if (share > 0.99) {
				out[i] = 0xff000000 | (built[2] << 16) | (built[1] << 8) | built[0]
				continue
			}
			const px = k.left + (c + 0.5) * k.scale
			const py = k.top + (r + 0.5) * k.scale
			const height = sample(elevations, px, py)
			const cover = known(covers[Math.floor(py) * SIZE + Math.floor(px)], height, lat)
			const wet = cover === WATER
			const reach = metres
			const east = sample(elevations, px + 1, py) - height
			const south = sample(elevations, px, py + 1) - height
			let b = shades[cover]
			if (style === 'natural') {
				// far away, one pixel covers many blocks: use the scale of the picture for the patterns
				const s = Math.max(1, metres / 8)
				const space = metres > 150
				const bx = Math.floor(wx / s)
				const bz = Math.floor(wz / s)
				const heat = heatAt(lat, height)
				const p = paletteAt(heat)
				const slope = wet || metres > 200 ? 0 : Math.hypot(east, south) / reach
				b =
					cover === TREES && !gap(bx, bz)
						? p.leaves[space ? 0 : Math.floor(smooth(bx / 40, bz / 40) * 2.99)]
						: choose(p, cover, heat, height, slope, bx, bz, space ? Infinity : 1)
			}
			// hills are lit from the north-west, stronger from far away so that mountains stand out
			const light = wet
				? 1
				: Math.max(0.55, Math.min(1.25, 1 + ((east + south) / reach) * (metres > 200 ? 3 : 0.8)))
			const color = average[b.texture]
			const red = Math.min(255, (((color & 255) * ((b.tint >> 16) & 255)) / 255) * light)
			const green = Math.min(255, ((((color >> 8) & 255) * ((b.tint >> 8) & 255)) / 255) * light)
			const blue = Math.min(255, ((((color >> 16) & 255) * (b.tint & 255)) / 255) * light)
			out[i] =
				0xff000000 |
				((blue + (built[2] - blue) * share) << 16) |
				((green + (built[1] - green) * share) << 8) |
				(red + (built[0] - red) * share)
		}
	}
	// WebGL cannot flip this kind of image while uploading it, so it is stored bottom-up as Cesium expects
	return createImageBitmap(data, { imageOrientation: 'flipY' })
}

async function run(job: Job): Promise<[Results[Job['kind']], Transferable[]]> {
	switch (job.kind) {
		case 'setup': {
			const next = setup(job.setup)
			if (!texturesUri) prepared = next
			await next
			return [null, []]
		}
		case 'height':
			return [await heightAt(job.lon, job.lat), []]
		case 'chunks': {
			await prepared
			return [await hasChunks(job.lon, job.lat), []]
		}
		case 'image': {
			await prepared
			const picture = await image(job.z, job.x, job.y, job.style)
			return [picture, [picture]]
		}
		case 'heights': {
			const result = await heights(job.z, job.x, job.y, job.samples)
			return [result, [result.buffer]]
		}
		case 'ground': {
			await prepared
			const result = await ground(job.x, job.z, job.level, job.style)
			return [result, result?.mesh ? [result.mesh.rects, result.mesh.quads] : []]
		}
		case 'outline':
			return [await outline(job.uri), []]
		case 'roadImage': {
			const picture = await roadImage(job.z, job.x, job.y, job.size)
			return [picture, [picture]]
		}
		case 'roads': {
			const picture = await roadSquare(job.x, job.z, job.level, job.size, job.tops, job.unit)
			return [picture, picture ? [picture] : []]
		}
		case 'tile': {
			const mesh = readTile(await (await get(job.url)).arrayBuffer())
			mesh.flats = levelQuads(
				mesh.quads,
				mesh.quadCounts.reduce((a, b) => a + b, 0),
			)
			return [
				mesh,
				[mesh.rects, mesh.quads, mesh.flats.buffer as ArrayBuffer, ...(mesh.heads ? [mesh.heads] : [])],
			]
		}
		case 'heads': {
			const pictures = await (await get(job.url)).arrayBuffer()
			return [pictures, [pictures]]
		}
	}
}

self.onmessage = async ({ data: { id, job } }: MessageEvent<{ id: number; job: Job }>) => {
	try {
		const [result, transfer] = await run(job)
		;(self as unknown as Worker).postMessage({ id, result } satisfies Reply, transfer)
	} catch (error) {
		self.postMessage({ id, error: String(error) } satisfies Reply)
	}
}
