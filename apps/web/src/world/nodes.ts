import type { BoundingSphere, Cartesian3 } from 'cesium'
import { PHONE } from '../quality'
import type { GpuTile, Item } from './blocks'
import type { inverse } from './frame'

// The converted tiles that are known, as a tree of squares: each has four finer ones below it.

export interface Manifest {
	version: number
	textures: { uri: string; columns: number; rows: number; names: string }
	/** Address of a file with one colour for every cell on the planet. */
	overview: string
	groups: Group[]
}

/** Up to 32 x 32 cells that are listed in one file. */
export interface Group {
	uri: string
	center: [number, number]
	/** Kilometres from the center to the farthest cell. */
	radius: number
	/** The group from above, for the view from far away. */
	far?: string
}

/** A cell as its group lists it. */
export interface Listed {
	id: string
	uri: string
	/** Address of its picture from above. */
	map: string
	center: [number, number]
	origin: [number, number]
	top: string
	heights: [number, number]
	frame: number[]
	footprint: string
}

/** Cells per side of a tile, blocks per side of a cell, and the coarsest level, where one tile fills a cell. */
export const TILE = 128
export const CELL = 4096
export const TOP = 5
/** Blocks are drawn up to this many metres away, and not at all from higher up than the ceiling. Beyond that, builds are only part of the picture on the ground. */
const RANGE = 12_000
export const CEILING = 10_000
/** From high up they are drawn farther away, so that they fill the whole screen until all of them go at once. */
export const rangeAt = (height: number) => RANGE * (1 + 0.35 * smooth((height - 4000) / 4000))
/** What was loaded stays until it is this much farther away, so that small moves do not load it again. */
export const KEEP = 1.15
/** Heads get their own picture when the camera comes this close to the square they are in, in metres. From further away they are a few pixels. */
export const HEADS = PHONE ? 50 : 90
/** A change of detail: blocks take the shape of coarser ones (only when those replace them), dissolve, and grow into their own shape. */
export const SHRINK_MS = 250
export const DISSOLVE_MS = 250
export const GROW_MS = 400
export const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t))
export const CACHE_BYTES = (PHONE ? 128 : 640) << 20
/** What one frame may send to the graphics card, so that the map stays smooth while it loads. */
export const UPLOAD_BYTES = (PHONE ? 2 : 6) << 20

/** A square at one level of detail. */
export interface Node {
	cell: Cell
	level: number
	/** Position in the cell, in tiles of this level. */
	x: number
	z: number
	/** Changes with the content. */
	name: string
	/** What is shown; it may be from an older version, until the new one has arrived. */
	gpu?: GpuTile
	shownName?: string
	/** Lowest and highest point in blocks, if known. */
	lo?: number
	hi?: number
	/** Nothing more to see at finer levels. */
	final?: boolean
	empty?: boolean
	children?: Node[]
	loading?: boolean
	/** Not before this time again, after something went wrong. */
	retry: number
	used: number
	sphere?: BoundingSphere
	sphereFor?: string
}

export interface Cell {
	id: string
	kind: 'build' | 'ground'
	/** Block position of the corner. */
	x: number
	z: number
	frame: number[]
	toLocal: ReturnType<typeof inverse>
	center: Cartesian3
	root: Node
	/** Builds: the list of all tiles, and the version of it that is in use. */
	uri: string
	listedUri?: string
	tiles?: Map<string, [string, number, number]>
	/** Ground: where the builds are, as text to compare, and how often that changed. */
	holes: string
	version: number
}

export interface Wanted {
	node: Node
	priority: number
}
/** A tile to draw, or the part of it that fills in for something that is still missing. */
export interface Choice {
	tile: GpuTile
	clip?: [number, number, number, number]
	key: string
	/** The square that it covers. */
	on: Node
}
export interface Drawn {
	item: Item
	on: Node
}
/** A square whose blocks are being replaced. Others can change at the same time, but it only changes again after this. */
export interface Change {
	arriving: Drawn[]
	leaving: Drawn[]
	start: number
	shrinks: boolean
	end: number
}

const squareKey = (cell: Cell, level: number, x: number, z: number) => `${cell.id}/${level}/${x}/${z}`
export const keyOf = (n: Node) => squareKey(n.cell, n.level, n.x, n.z)
/** Keys of a square and all larger ones around it. */
export function* around(n: Node) {
	for (let up = 0; n.level + up <= TOP; up++) yield squareKey(n.cell, n.level + up, n.x >> up, n.z >> up)
}
export const overlap = (a: Node, b: Node) => {
	const [small, large] = a.level < b.level ? [a, b] : [b, a]
	const up = large.level - small.level
	return small.x >> up === large.x && small.z >> up === large.z
}

let ids = 0
const tileIds = new WeakMap<GpuTile, number>()
export const idOf = (t: GpuTile) => tileIds.get(t) ?? (tileIds.set(t, ++ids), ids)
