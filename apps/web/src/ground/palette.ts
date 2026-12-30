import { SHADES } from '../globe/generated'
import { makeLook, noise, smooth, type Look } from './voxels'
import type { Setup } from './jobs'
import { get, pixels } from './sources'

// Which Minecraft blocks the ground consists of.

export const TREES = 10
const SHRUBS = 20
const GRASS = 30
const CROPS = 40
const BUILT = 50
const BARE = 60
const SNOW = 70
export const WATER = 80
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
interface Textures {
	/** Average colour of each texture. */
	average: Promise<Uint32Array>
	index: Record<string, number>
	solid: number[]
	grass: number[]
	foliage: number[]
}
export let textures: Textures | undefined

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
export const heatAt = (lat: number, height: number) =>
	Math.max(0, Math.min(1, (28 - 0.0075 * lat * lat - 0.0065 * Math.max(0, height) + 5) / 30))

export function paletteAt(heat: number) {
	const step = Math.round(heat * 40)
	let p = palettes.get(step)
	if (!p) palettes.set(step, (p = makePalette(step / 40)))
	return p
}

/** Whether the trees of a forest leave a gap here. */
export const gap = (x: number, z: number) => smooth(x / 9, z / 9) < 0.22

/**
 * Chooses the block for a land cover class. Everything changes in patches, because single blocks that differ look like noise from a distance.
 * @param x, z  block position, used for patterns
 * @param slope height difference per block
 * @param grain how much larger than usual the patterns are; far away, small ones would only flicker
 */
export function choose(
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
export let shades: Record<number, Look> = {}

/** Land cover where the map has none: the sea, the far north and small islands. */
export const known = (cover: number, height: number, lat: number) =>
	cover || (height <= 0 ? WATER : Math.abs(lat) > 60 ? SNOW : height < 3 ? BARE : GRASS)

export async function readTextures(s: Setup) {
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
export function surface(height: number, cover: number, lon: number, lat: number) {
	const water = cover === WATER || cover === 0
	if (height >= 0 || !water) return height
	for (const [w, s, e, n, level] of LOW_WATERS) if (lon > w && lon < e && lat > s && lat < n) return level
	return 0
}
