import { iconPixels } from '../ui/icons'

// How the names on the map look, and from which heights they show.

/** @property from, to height of the camera above the ground between which it shows, in metres */
export interface Town {
	size: number
	weight: number
	color: string
	order: number
	from: number
	to: number
	space: number
	italic?: boolean
	icon?: SpotIcon
}
/** A small sign in the style of the other icons: 7 by 7 pixels. */
export interface SpotIcon {
	color: string
	pixels: string[]
}

/** Countries, regions, cities, towns, villages, suburbs, hamlets, neighbourhoods: the same order as PLACES in apps/api/src/roads.ts. */
export const TOWNS: Town[] = [
	{ size: 17, weight: 700, color: '#ffffff', order: -100, from: 250_000, to: Infinity, space: 26 },
	{ size: 13, weight: 500, color: '#d9e2f0', order: -50, from: 80_000, to: 900_000, space: 30 },
	{ size: 17, weight: 600, color: '#ffffff', order: -66, from: 1500, to: 4_000_000, space: 26 },
	{ size: 15, weight: 600, color: '#ffffff', order: -45, from: 900, to: 160_000, space: 26 },
	{ size: 13.5, weight: 500, color: '#ffffff', order: -40, from: 500, to: 35_000, space: 24 },
	{ size: 13, weight: 500, color: '#e6ecf5', order: -35, from: 600, to: 18_000, space: 24 },
	{ size: 12, weight: 500, color: '#e6ecf5', order: -30, from: 250, to: 8000, space: 22 },
	{ size: 12, weight: 500, color: '#e6ecf5', order: -25, from: 250, to: 4000, space: 22 },
]
/** Water, parks, airports, stations, metro stations, sights, hospitals and universities, mountains: the same order as in packSpots in apps/api/src/roads.ts. */
export const SPOTS: Town[] = [
	{ size: 13, weight: 500, color: '#a9ceff', order: -48, from: 0, to: 9_000_000, space: 22, italic: true },
	{
		size: 12,
		weight: 500,
		color: '#b9f0a8',
		order: -22,
		from: 0,
		to: 60_000,
		space: 20,
		icon: {
			color: '#3f9b35',
			pixels: ['...#...', '..###..', '.#####.', '..###..', '.#####.', '#######', '...#...'],
		},
	},
	{
		size: 12.5,
		weight: 500,
		color: '#cfe0ff',
		order: -38,
		from: 0,
		to: 120_000,
		space: 22,
		icon: {
			color: '#3f76e4',
			pixels: ['...#...', '...#...', '..###..', '#######', '...#...', '..###..', '.......'],
		},
	},
	{
		size: 12,
		weight: 500,
		color: '#cfe0ff',
		order: -24,
		from: 0,
		to: 9000,
		space: 20,
		icon: {
			color: '#3f76e4',
			pixels: ['.#####.', '.#...#.', '.#...#.', '.#####.', '.#.#.#.', '.#####.', '#.....#'],
		},
	},
	{
		size: 11.5,
		weight: 500,
		color: '#cfe0ff',
		order: -4,
		from: 0,
		to: 2200,
		space: 20,
		icon: {
			color: '#3f76e4',
			pixels: ['.......', '#.....#', '##...##', '#.#.#.#', '#..#..#', '#.....#', '.......'],
		},
	},
	{
		size: 12,
		weight: 500,
		color: '#ffe0b0',
		order: -18,
		from: 0,
		to: 3500,
		space: 20,
		icon: {
			color: '#c9701a',
			pixels: ['...#...', '.#####.', '#######', '.#.#.#.', '.#.#.#.', '.#.#.#.', '#######'],
		},
	},
	{
		size: 12,
		weight: 500,
		color: '#ffd0d6',
		order: -12,
		from: 0,
		to: 3500,
		space: 20,
		icon: {
			color: '#c8404f',
			pixels: ['..###..', '..###..', '#######', '#######', '#######', '..###..', '..###..'],
		},
	},
	{
		size: 11.5,
		weight: 500,
		color: '#efe3d2',
		order: -20,
		from: 0,
		to: 25_000,
		space: 20,
		icon: {
			color: '#7a6248',
			pixels: ['.......', '...#...', '..###..', '..###..', '.#####.', '#######', '.......'],
		},
	},
]
/** Warps with a name or at least a sign, after cities and towns, but before everything else. */
export const WARP: Town = { size: 13, weight: 600, color: '#ecd9ff', order: -43, from: 0, to: 150_000, space: 22 }
/** Where there is no room for the sign, or from higher up, a warp is a dot. It leaves between these heights. */
export const DOTS_TO = [500_000, 900_000]
export const WARP_SIGN = iconPixels('warps')
export const MOST_SIGNS = 30
/** From how many metres away the streets of each kind have names, the same order as KINDS in apps/api/src/roads.ts. Every kind also needs the room for it. */
export const STREETS_WITHIN = [60_000, 30_000, 12_000, 6000, 3500, 1600, 500, 350]
/** The same for road numbers. */
export const NUMBERS_WITHIN = [500_000, 120_000, 30_000, 12_000]
/** Icons are this wide on a dark-edged square, and their text starts this far below their middle. */
export const ICON = 18
export const BELOW = 18
export const WARP_ICON = 24
export const WARP_BELOW = 22
/** Where the letters of a label go on the screen. */
