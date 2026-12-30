import { BTE_PROJECTION } from 'bte-projection'
import { Mosaic, Picture } from './far'
import type { Setup } from './jobs'
import { get, latOf, lonOf, pixels, remember, SIZE } from './sources'

// What teams have built, seen from above.

export const CELL = 4096
const TILE = 128
const MAP = CELL / 8
export const GROUP = CELL * 32
const VIEW = 16
const PART = CELL * 8
const OVERVIEW = 128
/** Up to these levels, builds come from the picture of the whole planet, of groups, from the small pictures of cells, and from those of parts of groups. Deeper ones use the pictures of cells. */
const PLANET_LEVEL = 5
const GROUP_LEVEL = 7
const VIEW_LEVEL = 8
const PART_LEVEL = 10

const GRID = 8
/**
 * Block position inside a map tile. Projecting every pixel would be slow, so an 8 x 8 grid is projected and
 * filled in between; the error is below a tenth of a block wherever single blocks can be seen.
 */
export function blockGrid(z: number, x: number, y: number) {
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

/** Corner on the BTE grid, and what its group tells about it. */
interface Cell {
	x: number
	z: number
	map: string
	view: Uint8Array
	footprint: Uint8Array
}
export const square = (x: number, z: number, size: number) => `${Math.floor(x / size)},${Math.floor(z / size)}`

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
export let groups = new Map<string, string>()
/** Address of each group's picture from above. */
let fars = new Map<string, string>()

const bytes = (base64: string) => Uint8Array.from(atob(base64), (s) => s.charCodeAt(0))
export const readGroup = remember(100, async (uri): Promise<Members> => {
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
export async function outline(uri: string): Promise<string | null> {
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

export async function hasChunks(lon: number, lat: number): Promise<boolean> {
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
export async function buildsIn(z: number, locate: ReturnType<typeof blockGrid>): Promise<Mosaic> {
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

/** Reads which builds there are now. They count once the function that this gives is called. */
export async function setBuilds(s: Setup): Promise<() => void> {
	const colors = await readOverview(s.overview)
	return () => {
		overview = colors
		const keys = s.groups.map((g) => [/groups\/(-?\d+)_(-?\d+)\./.exec(g.uri)!.slice(1).join(), g] as const)
		groups = new Map(keys.map(([key, g]) => [key, g.uri]))
		fars = new Map(keys.flatMap(([key, g]) => (g.far ? [[key, g.far]] : [])))
	}
}
