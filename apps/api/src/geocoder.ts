import { createHash } from 'node:crypto'
import { simplify, type Point } from './borders.ts'
import { normalise, type Result } from './search.ts'

/** What is known of an area on the map: its outline as rings of [lon, lat, lon, lat, ...]. */
export interface Area {
	osm: string
	name: string
	detail: string
	type: string
	lon: number
	lat: number
	box: [number, number, number, number]
	rings: number[][]
}

/** An answer of Nominatim, as far as it is used. */
export interface Found {
	osm_type?: string
	osm_id?: number
	lat: string
	lon: string
	category: string
	type: string
	addresstype?: string
	name?: string
	display_name: string
	address?: Record<string, string>
	boundingbox: [string, string, string, string]
	geojson?: { type: 'Polygon'; coordinates: Point[][] } | { type: 'MultiPolygon'; coordinates: Point[][][] }
}

/** The queue is full. */
export class Busy extends Error {}

/**
 * Asks Nominatim, the search of OpenStreetMap. The free service allows one question per second and none while somebody is still typing,
 * so questions wait for their turn here, and answers must be kept.
 */
export class Geocoder {
	private readonly address: string
	private readonly agent: string
	private readonly pause: number
	private waiting = 0
	private turn: Promise<unknown> = Promise.resolve()

	/** @param pause least milliseconds between two questions of this process */
	constructor(address: string, agent: string, pause: number) {
		this.address = address.replace(/\/$/, '')
		this.agent = agent
		this.pause = pause
	}

	private async ask(what: 'search' | 'lookup', query: Record<string, string>): Promise<Found[]> {
		if (this.waiting >= 12) throw new Busy('Too many searches are waiting')
		this.waiting++
		const mine = this.turn
		let done = () => {}
		this.turn = new Promise<void>((resolve) => (done = resolve))
		try {
			await mine
			const r = await fetch(
				`${this.address}/${what}?${new URLSearchParams({ format: 'jsonv2', addressdetails: '1', 'accept-language': 'en', ...query })}`,
				{ headers: { 'User-Agent': this.agent }, signal: AbortSignal.timeout(15_000) },
			)
			if (!r.ok) throw new Error(`Nominatim: ${r.status}`)
			return (await r.json()) as Found[]
		} finally {
			this.waiting--
			setTimeout(done, this.pause)
		}
	}

	/** Finds streets, addresses, buildings and anything else. @param near where to look first, if known */
	async find(text: string, near?: [number, number]): Promise<Result[]> {
		const found = await this.ask('search', {
			q: text,
			limit: '10',
			...(near && { viewbox: [near[0] - 0.7, near[1] + 0.5, near[0] + 0.7, near[1] - 0.5].join() }),
		})
		const seen = new Set<string>()
		return found
			.map(resultOf)
			.filter((r) => {
				const key = `${r.name}\n${r.detail}` // long streets come in pieces
				return !seen.has(key) && seen.add(key)
			})
			.slice(0, 8)
	}

	/** The area with this id, such as R897671. */
	async area(osm: string): Promise<Area | null> {
		return areaOf(
			(await this.ask('lookup', { osm_ids: osm, polygon_geojson: '1', polygon_threshold: '0.0003' }))[0],
		)
	}

	/** The area of a town, region or country from our own list. @param size metres across, from 20 km for regions and countries */
	async areaNamed(name: string, detail: string, lon: number, lat: number, size: number): Promise<Area | null> {
		return areaOf(
			bestMatch(
				await this.ask('search', {
					q: [name, detail].filter(Boolean).join(', '),
					limit: '8',
					polygon_geojson: '1',
					polygon_threshold: '0.0003',
				}),
				name,
				lon,
				lat,
				Math.max(25, size / 1000),
				size >= 20_000,
			),
		)
	}
}

/** Kilometres between two places, roughly. */
const apart = (a: [number, number], b: [number, number]) =>
	Math.hypot((a[0] - b[0]) * Math.cos((((a[1] + b[1]) / 2) * Math.PI) / 180), a[1] - b[1]) * 111.3

const LARGE = /^(country|state|region|province|county|state_district|territory|archipelago|island)$/

/**
 * Of several with the same name, the one that is meant: an area close enough, a town for a town and a region for a region,
 * best with exactly that name. Names can differ: the town of Gent is called "Ghent" there, but its district "Gent".
 */
export function bestMatch(
	found: Found[],
	name: string,
	lon: number,
	lat: number,
	far: number,
	large = false,
): Found | undefined {
	const wanted = normalise(name)
	const inside = ({ boundingbox: b }: Found) =>
		lat >= Number(b[0]) && lat <= Number(b[1]) && lon >= Number(b[2]) && lon <= Number(b[3])
	const score = (f: Found) =>
		(LARGE.test(f.addresstype ?? '') === large ? 2 : 0) +
		((f.name ?? '').split(/ [-/] /).some((n) => normalise(n) === wanted) ? 1 : 0)
	// sort keeps the order of those that are equal, which is by importance
	return found
		.filter(
			(f) =>
				f.category === 'boundary' &&
				/Polygon$/.test(f.geojson?.type ?? '') &&
				(inside(f) || apart([Number(f.lon), Number(f.lat)], [lon, lat]) < far),
		)
		.sort((a, b) => score(b) - score(a))[0]
}

const words = (s: string) => {
	const t = s.replaceAll('_', ' ')
	return t.charAt(0).toUpperCase() + t.slice(1)
}
/** "Rue Neuve - Nieuwstraat" is shown as "Rue Neuve". */
const one = (s: string) => s.split(/ [-/] /)[0]

function resultOf(f: Found): Result {
	const a = f.address ?? {}
	const street = a.road ?? a.pedestrian ?? a.footway
	const isStreet = f.category === 'highway' && !!f.name
	const name = one(f.name || [street, a.house_number].filter(Boolean).join(' ') || f.display_name.split(', ')[0])
	const town = a.city ?? a.town ?? a.village ?? a.municipality ?? a.hamlet
	const parts = [
		f.category === 'boundary' || isStreet || !f.name
			? undefined
			: [street, a.house_number].filter(Boolean).join(' '),
		town,
		a.state ?? a.region ?? a.province ?? a.county,
		a.country,
	]
	const detail = [...new Set(parts.filter((p): p is string => !!p).map(one))].filter((p) => p !== name).join(', ')
	const [south, north, west, east] = f.boundingbox.map(Number)
	const size =
		Math.max(apart([west, (south + north) / 2], [east, (south + north) / 2]), (north - south) * 111.3) * 1000
	const area = f.category === 'boundary' || (f.category === 'place' && f.osm_type === 'relation')
	return {
		kind: area ? 'area' : isStreet ? 'street' : 'spot',
		name,
		detail,
		type: isStreet
			? 'Street'
			: f.category === 'boundary'
				? words(f.addresstype ?? 'area')
				: f.name
					? words(f.type === 'yes' ? f.category : f.type)
					: 'Address',
		lon: +Number(f.lon).toFixed(6),
		lat: +Number(f.lat).toFixed(6),
		size: Math.round(Math.max(120, size)),
		...(area && { osm: `${f.osm_type![0].toUpperCase()}${f.osm_id}`, box: [west, south, east, north] }),
	}
}

/** Area enclosed by a ring, in square degrees at that latitude. */
function sizeOf(ring: Point[]): number {
	let sum = 0
	for (let i = 1; i < ring.length; i++) sum += ((ring[i][0] - ring[i - 1][0]) * (ring[i][1] + ring[i - 1][1])) / 2
	return Math.abs(sum) * Math.cos((ring[0][1] * Math.PI) / 180)
}

/** @return null if it has no outline */
export function areaOf(f: Found | undefined): Area | null {
	if (!f?.osm_type || !f.geojson || !/^(Multi)?Polygon$/.test(f.geojson.type)) return null
	const { osm, name, detail, type = '', lon, lat } = resultOf({ ...f, category: 'boundary' })
	const polygons: Point[][][] = f.geojson.type === 'Polygon' ? [f.geojson.coordinates] : f.geojson.coordinates
	const all = polygons.flat()
	const largest = Math.max(...all.map(sizeOf))
	const kept = all
		.map((r) => ({ r, size: sizeOf(r) }))
		.filter((x) => x.size > largest / 20_000)
		.sort((a, b) => b.size - a.size)
		.slice(0, 300)
	// as fine as can be seen when the whole fits on the screen, and some more for coming closer
	const tolerance = Math.sqrt(largest) / 1500
	const rings = kept
		.map(({ r }) => {
			// a ring ends where it starts, so it is simplified in two halves
			const half = r.length >> 1
			return [
				...simplify(r.slice(0, half + 1), tolerance),
				...simplify(r.slice(half), tolerance).slice(1),
			].flatMap((p) => [+p[0].toFixed(5), +p[1].toFixed(5)])
		})
		.filter((r) => r.length >= 8)
	// the main part and what lies near it: France should not be shown as the whole world because of its islands
	const boxes = kept.filter((k) => k.size > largest / 30).map(({ r }) => boxOf(r))
	const covers = (b: Area['box']) => b[0] <= lon && b[2] >= lon && b[1] <= lat && b[3] >= lat
	const main = boxes.find(covers) ?? boxes[0]
	const [w, h] = [main[2] - main[0], main[3] - main[1]]
	const whole = [...main] as Area['box']
	for (const c of boxes)
		if (c[0] < main[2] + w && c[2] > main[0] - w && c[1] < main[3] + h && c[3] > main[1] - h)
			for (const i of [0, 1, 2, 3]) whole[i] = i < 2 ? Math.min(whole[i], c[i]) : Math.max(whole[i], c[i])
	return { osm: osm!, name, detail, type, lon, lat, box: whole, rings }
}

function boxOf(ring: Point[]): Area['box'] {
	const box: Area['box'] = [Infinity, Infinity, -Infinity, -Infinity]
	for (const [x, y] of ring)
		[box[0], box[1], box[2], box[3]] = [
			Math.min(box[0], x),
			Math.min(box[1], y),
			Math.max(box[2], x),
			Math.max(box[3], y),
		]
	return box
}

/** Name of the file with the answer to a question. */
export const answerName = (...question: (string | number)[]) =>
	createHash('sha256').update(JSON.stringify(question)).digest('hex').slice(0, 24)
