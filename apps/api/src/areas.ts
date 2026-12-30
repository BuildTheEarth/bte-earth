import fs from 'node:fs'

type Ring = [number, number][]

/** Whether a point is inside: every ring, holes included, that it is in switches the answer. */
export function contains(rings: Iterable<ArrayLike<number>>, lon: number, lat: number): boolean {
	let inside = false
	for (const r of rings)
		for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
			if (
				r[i + 1] > lat !== r[j + 1] > lat &&
				lon < ((r[j] - r[i]) * (lat - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]
			)
				inside = !inside
		}
	return inside
}

export function flatten(geometry: { type: string; coordinates: unknown }): Float64Array[] {
	const polygons = (
		geometry.type === 'Polygon'
			? [geometry.coordinates]
			: geometry.type === 'MultiPolygon'
				? geometry.coordinates
				: []
	) as Ring[][]
	return polygons.flatMap((p) => p.map((ring) => Float64Array.from(ring.flatMap(([x, y]) => [x, y]))))
}

interface Area {
	properties: { team: string }
	geometry: Parameters<typeof flatten>[0]
}

/** Which team's land a place is on, by the same rule as the converter: the first area in the file wins. */
export class TeamAreas {
	private readonly areas: { team: string; rings: { box: number[]; points: Float64Array }[] }[]

	constructor(file: string) {
		this.areas = (JSON.parse(fs.readFileSync(file, 'utf8')) as { features: Area[] }).features.map((f) => ({
			team: f.properties.team,
			rings: flatten(f.geometry).map((points) => {
				const box = [Infinity, Infinity, -Infinity, -Infinity]
				for (let i = 0; i < points.length; i += 2) {
					box[0] = Math.min(box[0], points[i])
					box[1] = Math.min(box[1], points[i + 1])
					box[2] = Math.max(box[2], points[i])
					box[3] = Math.max(box[3], points[i + 1])
				}
				return { box, points }
			}),
		}))
	}

	owner(lon: number, lat: number): string | undefined {
		return this.areas.find((a) =>
			contains(
				a.rings
					.filter(({ box: b }) => lon >= b[0] && lat >= b[1] && lon <= b[2] && lat <= b[3])
					.map((r) => r.points),
				lon,
				lat,
			),
		)?.team
	}
}
