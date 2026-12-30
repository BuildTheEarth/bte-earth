import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import { clip, simplify, type Point } from './borders.ts'

/** Deepest map tiles with roads. */
export const MAX_ROAD_LEVEL = 14
/** Kinds of roads, the most important first. The page has a look for each, in this order. */
const KINDS: Record<string, number> = {
	motorway: 0,
	trunk: 1,
	primary: 2,
	secondary: 3,
	tertiary: 4,
	minor: 5,
	busway: 5,
	raceway: 5,
	service: 6,
	path: 7,
	track: 7,
	rail: 8,
	transit: 8,
}
/** Added to the kind. */
export const TUNNEL = 16
export const RAMP = 32

/** Whole numbers, each point as the step from the one before. */
function steps(line: Point[]): number[] {
	let x = 0
	let y = 0
	return line.flatMap((p) => {
		const [a, b] = [Math.round(p[0]), Math.round(p[1])]
		const step = [a - x, b - y]
		;[x, y] = [a, b]
		return step
	})
}

/** Lines of a map tile that is 4096 wide, as JSON: [kind, x, y, step x, step y, ...] for each. They reach a little into the neighbours, so that wide roads have no gaps. */
export function packRoads(tile: Uint8Array): Uint8Array {
	const layer = new VectorTile(new PbfReader(tile)).layers.transportation
	const out: number[][] = []
	for (let i = 0; layer && i < layer.length; i++) {
		const feature = layer.feature(i)
		const p = feature.properties
		const kind = KINDS[String(p.class)]
		const tunnel = p.brunnel === 'tunnel'
		if (kind === undefined || feature.type !== 2 || (tunnel && kind > 5) || p.indoor) continue
		for (const line of feature.loadGeometry()) {
			const points = simplify(
				line.map((q): Point => [(q.x * 4096) / feature.extent, (q.y * 4096) / feature.extent]),
				1.5,
			)
			if (points.length > 1) out.push([kind + (tunnel ? TUNNEL : 0) + (p.ramp ? RAMP : 0), ...steps(points)])
		}
	}
	return Buffer.from(JSON.stringify(out))
}

/** Kinds of places, the largest first. The page has a look for each, in this order. */
const PLACES: Record<string, number> = {
	country: 0,
	state: 1,
	province: 1,
	city: 2,
	town: 3,
	village: 4,
	suburb: 5,
	quarter: 5,
	hamlet: 6,
	neighbourhood: 7,
}

/** Names of countries, towns and so on in a map tile, as JSON: [name, kind, rank, x, y]. A low rank is an important place. */
export function packPlaces(tile: Uint8Array): Uint8Array {
	const layer = new VectorTile(new PbfReader(tile)).layers.place
	const out: [string, number, number, number, number][] = []
	for (let i = 0; layer && i < layer.length; i++) {
		const feature = layer.feature(i)
		const p = feature.properties
		const kind = PLACES[String(p.class)]
		const name = String(p.name_en || p['name:latin'] || p.name || '').trim()
		if (kind === undefined || feature.type !== 1 || !name || name.length > 60) continue
		const { x, y } = feature.loadGeometry()[0][0]
		const n = 4096 / feature.extent
		const [a, b] = [Math.round(x * n), Math.round(y * n)]
		// tiles repeat what is just outside of them
		if (a >= 0 && b >= 0 && a < 4096 && b < 4096) out.push([name, kind, Number(p.rank) || 20, a, b])
	}
	// more towns than this never fit on a screen
	const count = new Map<number, number>()
	return Buffer.from(
		JSON.stringify(
			out
				.sort((a, b) => a[2] - b[2])
				.filter(([, kind]) => !kind || (count.set(kind, (count.get(kind) ?? 0) + 1), count.get(kind)! <= 60)),
		),
	)
}

/** What is worth finding besides towns: water, parks, airports, stations, metro stations, sights, hospitals and universities, mountains. The page has a look for each, in this order. */
const WATER = 0
const PARK = 1
const AIRPORT = 2
const STATION = 3
const METRO = 4
const SIGHT = 5
const PUBLIC = 6
const PEAK = 7
const SPOTS: Record<string, number> = {
	'park/park': PARK,
	'park/nature_reserve': PARK,
	'railway/station': STATION,
	'railway/halt': STATION,
	'railway/subway': METRO,
	museum: SIGHT,
	castle: SIGHT,
	zoo: SIGHT,
	stadium: SIGHT,
	monument: SIGHT,
	attraction: SIGHT,
	theatre: SIGHT,
	'art_gallery/museum': SIGHT,
	'town_hall/townhall': SIGHT,
	theme_park: SIGHT,
	aquarium: SIGHT,
	'library/library': SIGHT,
	'college/university': PUBLIC,
	'college/college': PUBLIC,
	'hospital/hospital': PUBLIC,
}
/** Most of each kind in one map tile: the most important ones. */
const MOST_SPOTS = [12, 10, 4, 12, 12, 16, 8, 6]

/** Landmarks, parks, stations and water in a map tile, as JSON: [name, kind, rank, x, y]. A low rank is an important place. */
export function packSpots(tile: Uint8Array): Uint8Array {
	const { layers } = new VectorTile(new PbfReader(tile))
	const out: [string, number, number, number, number][] = []
	const seen = new Set<string>()
	const add = (
		layerName: string,
		kindOf: (p: Record<string, unknown>) => number | undefined,
		rankOf = (p: Record<string, unknown>) => Number(p.rank) || 30,
	) => {
		const layer = layers[layerName]
		for (let i = 0; layer && i < layer.length; i++) {
			const feature = layer.feature(i)
			const p = feature.properties
			const kind = kindOf(p)
			const name = String(p['name:latin'] || p.name || '').trim()
			if (kind === undefined || !name || name.length > 60) continue
			// lakes are named along a line; its middle will do
			const line = feature.type === 3 ? undefined : feature.loadGeometry()[0]
			const middle = line?.[line.length >> 1]
			if (!middle) continue
			const n = 4096 / feature.extent
			const [a, b] = [Math.round(middle.x * n), Math.round(middle.y * n)]
			const key = `${kind} ${name}`
			if (a < 0 || b < 0 || a >= 4096 || b >= 4096 || seen.has(key)) continue // a station is often there once for each platform
			seen.add(key)
			out.push([name, kind, rankOf(p), a, b])
		}
	}
	add(
		'water_name',
		() => WATER,
		(p) => ({ ocean: 1, sea: 2, bay: 8 })[String(p.class)] ?? 20,
	)
	add(
		'park',
		(p) => (p.class === 'national_park' && Number(p.rank) <= 3 ? PARK : undefined),
		() => 1,
	)
	add(
		'aerodrome_label',
		(p) => (p.iata ? AIRPORT : undefined),
		(p) => (p.class === 'international' ? 1 : 5),
	)
	add('mountain_peak', (p) => (p.class === 'peak' && Number(p.rank) <= 2 ? PEAK : undefined))
	add('poi', (p) => SPOTS[`${p.class}/${p.subclass}`] ?? SPOTS[String(p.class)] ?? SPOTS[String(p.subclass)])
	const count = MOST_SPOTS.map(() => 0)
	return Buffer.from(
		JSON.stringify(out.sort((a, b) => a[2] - b[2]).filter(([, kind]) => count[kind]++ < MOST_SPOTS[kind])),
	)
}

/** Street names and road numbers of a map tile, as JSON: [text, kind, 1 for a number, x, y, step x, step y, ...]. */
export function packNames(tile: Uint8Array): Uint8Array {
	const layer = new VectorTile(new PbfReader(tile)).layers.transportation_name
	const out: (string | number)[][] = []
	for (let i = 0; layer && i < layer.length; i++) {
		const feature = layer.feature(i)
		const p = feature.properties
		const kind = KINDS[String(p.class)]
		const name = String(p.name ?? '').trim()
		const number = String(p.ref ?? '').trim()
		if (kind === undefined || feature.type !== 2 || kind === 8 || p.indoor || (Number(p.layer) < 0 && kind > 5))
			continue
		for (const line of feature.loadGeometry())
			for (const part of clip(
				line.map((q): Point => [(q.x * 4096) / feature.extent, (q.y * 4096) / feature.extent]),
				4096,
			)) {
				const points = steps(simplify(part, 3))
				if (name && name.length <= 60) out.push([name, kind, 0, ...points])
				// several numbers on one road come as "E40;E314"
				if (number && kind <= 3) out.push([number.split(';')[0].slice(0, 8), kind, 1, ...points])
			}
	}
	return Buffer.from(JSON.stringify(out))
}
