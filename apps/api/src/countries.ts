import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { contains } from './areas.ts'

/** Territories without a number of their own in the map, by its names for them. The disputed ones have the code that ISO gives the land. */
const CODES: Record<string, string> = {
	Kosovo: 'XK',
	Somaliland: 'SO',
	'N. Cyprus': 'CY',
	'Cyprus U.N. Buffer Zone': 'CY',
	Dhekelia: 'GB',
	Akrotiri: 'GB',
	'USNB Guantanamo Bay': 'CU',
	Baikonur: 'KZ',
	'Indian Ocean Ter.': 'CX',
	'Coral Sea Is.': 'AU',
	'Clipperton I.': 'FR',
}
/** Indexes of the lines around a country, per ring. */
type Country = { id?: string; properties: { name: string } } & (
	| { type: 'Polygon'; arcs: number[][] }
	| { type: 'MultiPolygon'; arcs: number[][][] }
	| { type: null; arcs?: undefined }
)

interface Ring {
	box: [number, number, number, number]
	points: Float64Array
}

/** In which country a place is, from Natural Earth's borders. They are right to about a kilometre. */
export class Countries {
	private readonly countries: { code: string; rings: Ring[] }[]
	private readonly known = new Map<string, string | undefined>()

	constructor(file = fileURLToPath(import.meta.resolve('world-atlas/countries-10m.json'))) {
		const {
			transform: { scale, translate },
			arcs,
			objects,
		} = JSON.parse(fs.readFileSync(file, 'utf8'))
		// TopoJSON: neighbours share the lines between them, and each line is written as steps from its first point
		const lines = (arcs as [number, number][][]).map((arc) => {
			let x = 0
			let y = 0
			return arc.map(([dx, dy]) => [(x += dx) * scale[0] + translate[0], (y += dy) * scale[1] + translate[1]])
		})
		const ring = (parts: number[]): Ring => {
			const all = parts.flatMap((i) => (i < 0 ? [...lines[~i]].reverse() : lines[i])).map((p) => [...p])
			const box: Ring['box'] = [Infinity, Infinity, -Infinity, -Infinity]
			// Russia, Fiji and Antarctica go on across 180 degrees: past it, count on to 190 instead of starting again at -170
			for (let i = 1; i < all.length; i++) all[i][0] += 360 * Math.round((all[i - 1][0] - all[i][0]) / 360)
			const [first, last] = [all[0], all[all.length - 1]]
			if (Math.abs(last[0] - first[0]) > 180) all.push([last[0], -90], [first[0], -90], [...first]) // around the South Pole
			for (const [x, y] of all)
				[box[0], box[1], box[2], box[3]] = [
					Math.min(box[0], x),
					Math.min(box[1], y),
					Math.max(box[2], x),
					Math.max(box[3], y),
				]
			return { box, points: Float64Array.from(all.flat()) }
		}
		this.countries = (objects.countries.geometries as Country[]).flatMap((g) => {
			const code = g.id ? new Intl.Locale(`und-${g.id}`).region : CODES[g.properties.name]
			return code && g.arcs ? { code, rings: (g.type === 'Polygon' ? g.arcs : g.arcs.flat()).map(ring) } : []
		})
	}

	private on(lon: number, lat: number): string | undefined {
		const inside = (rings: Ring[], x: number) =>
			contains(
				rings.filter(({ box: b }) => x >= b[0] && lat >= b[1] && x <= b[2] && lat <= b[3]).map((r) => r.points),
				x,
				lat,
			)
		return this.countries.find(
			({ rings }) => inside(rings, lon) || inside(rings, lon + 360) || inside(rings, lon - 360),
		)?.code
	}

	/** Two letters, such as BE. Just off the coast, on a pier or a new island, it is the nearest country. Undefined at sea. */
	at(lon: number, lat: number): string | undefined {
		const key = `${lon.toFixed(3)},${lat.toFixed(3)}` // people stay in the same area for hours
		if (this.known.has(key)) return this.known.get(key)
		let code = this.on(lon, lat)
		for (const km of [3, 10, 20])
			for (let i = 0; i < 8 && !code; i++) {
				const turn = (i * Math.PI) / 4
				code = this.on(
					lon + (Math.cos(turn) * km) / 111 / Math.max(0.05, Math.cos((lat * Math.PI) / 180)),
					lat + (Math.sin(turn) * km) / 111,
				)
			}
		if (this.known.size > 20_000) this.known.clear()
		this.known.set(key, code)
		return code
	}
}
