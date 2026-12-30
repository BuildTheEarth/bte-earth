// Makes the file with the area of every build team, for "receiver set-areas". Usage: node build-areas.mjs [OUT.geojson]
// Borders: OpenStreetMap (ODbL). Which country belongs to which team: BTE API plus area-overrides.json.
// "manual" in that file takes {"team": NAME, "name": TEXT, "polygon": [[lon, lat], ...]} and beats every border.
import fs from 'node:fs'

const root = new URL('../..', import.meta.url)
const out = process.argv[2] ?? new URL('data/areas.geojson', root)
const cache = new URL('data/cache/borders/', root)
const overrides = JSON.parse(fs.readFileSync(new URL('area-overrides.json', import.meta.url)))
const TOLERANCE = 5 // metres
fs.mkdirSync(cache, { recursive: true })

async function get(url, headers = {}) {
	for (let attempt = 1; ; attempt++)
		try {
			const r = await fetch(url, {
				headers: { 'User-Agent': 'map-build-script/1.0', ...headers },
				signal: AbortSignal.timeout(120_000),
			})
			if (!r.ok) throw new Error(`${url}: ${r.status}`)
			return await r.json()
		} catch (error) {
			if (attempt === 4) throw error
			await new Promise((done) => setTimeout(done, 3000 * attempt))
		}
}

const query =
	'SELECT ?c ?r WHERE { {?i wdt:P297 ?c; wdt:P402 ?r} UNION {?i wdt:P300 ?c; wdt:P402 ?r. FILTER(STRSTARTS(?c,"US-"))} }'
const relations = new Map()
for (const b of (
	await get(`https://query.wikidata.org/sparql?query=${encodeURIComponent(query)}`, { Accept: 'application/json' })
).results.bindings)
	relations.set(b.c.value, [...(relations.get(b.c.value) ?? []), Number(b.r.value)])
for (const [code, id] of Object.entries(overrides.relations)) relations.set(code, [id])

const wanted = []
const teams = await get('https://api.buildtheearth.net/api/v1/buildteams')
const missing = []
for (const team of teams) {
	const o = overrides.teams[team.name]
	const codes = o
		? (o.codes ?? [])
		: (team.location ?? '')
				.split(/[^A-Za-z]+/)
				.map((c) => c.toUpperCase())
				.filter((c) => c.length === 2)
	for (const code of codes)
		if (relations.has(code)) for (const id of relations.get(code)) wanted.push({ team, name: code, id })
		else missing.push(`${team.name}: ${code}`)
	for (const [name, id] of Object.entries(o?.relations ?? {})) wanted.push({ team, name, id })
}

/** Leaves out points that lie within the tolerance of the line between their neighbours (Douglas-Peucker). */
function simplify(ring) {
	const keep = new Uint8Array(ring.length)
	const stretch = Math.cos((ring[0][1] * Math.PI) / 180)
	const limit = (TOLERANCE / 111320) ** 2
	// a ring starts where it ends, so cut it at the point farthest away
	let far = 0
	let most = -1
	ring.forEach((p, i) => {
		const d = ((p[0] - ring[0][0]) * stretch) ** 2 + (p[1] - ring[0][1]) ** 2
		if (d > most) [most, far] = [d, i]
	})
	keep[0] = keep[far] = keep[ring.length - 1] = 1
	const stack = [
		[0, far],
		[far, ring.length - 1],
	]
	while (stack.length) {
		const [a, b] = stack.pop()
		const ax = ring[a][0] * stretch
		const ay = ring[a][1]
		const dx = ring[b][0] * stretch - ax
		const dy = ring[b][1] - ay
		const length = dx * dx + dy * dy
		let worst = limit
		let at = -1
		for (let i = a + 1; i < b; i++) {
			const px = ring[i][0] * stretch - ax
			const py = ring[i][1] - ay
			const t = length ? Math.max(0, Math.min(1, (px * dx + py * dy) / length)) : 0
			const d = (px - t * dx) ** 2 + (py - t * dy) ** 2
			if (d > worst) [worst, at] = [d, i]
		}
		if (at > 0) {
			keep[at] = 1
			stack.push([a, at], [at, b])
		}
	}
	return ring.filter((_, i) => keep[i])
}

/** Square kilometres, good enough to compare areas. */
const size = (ring) =>
	Math.abs(
		(ring.reduce((sum, p, i) => {
			const q = ring[(i + 1) % ring.length]
			return (
				sum +
				(((q[0] - p[0]) * Math.PI) / 180) *
					(2 + Math.sin((p[1] * Math.PI) / 180) + Math.sin((q[1] * Math.PI) / 180))
			)
		}, 0) *
			6371 ** 2) /
			2,
	)

async function border(id) {
	const file = new URL(`${id}.json`, cache)
	if (!fs.existsSync(file)) {
		const g = await get(`https://polygons.openstreetmap.fr/get_geojson.py?id=${id}&params=0`)
		const geometry = g.type === 'GeometryCollection' ? g.geometries[0] : g
		const polygons = (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates)
			.map((p) => p.map(simplify).filter((r) => r.length > 3))
			.filter((p) => p.length)
		fs.writeFileSync(file, JSON.stringify(polygons))
	}
	return JSON.parse(fs.readFileSync(file))
}

const features = overrides.manual.map((m) => {
	const team = teams.find((t) => t.name === m.team)
	if (!team) throw new Error(`Unknown team in area-overrides.json: ${m.team}`)
	return {
		type: 'Feature',
		properties: {
			team: team.id,
			teamName: team.name,
			name: m.name,
			manual: true,
			km2: Math.round(size(m.polygon)),
		},
		geometry: { type: 'MultiPolygon', coordinates: [[m.polygon]] },
	}
})
let next = 0
await Promise.all(
	Array.from({ length: 6 }, async () => {
		while (next < wanted.length) {
			const { team, name, id } = wanted[next++]
			try {
				const polygons = await border(id)
				const km2 = polygons.reduce(
					(sum, p) => sum + size(p[0]) - p.slice(1).reduce((s, hole) => s + size(hole), 0),
					0,
				)
				features.push({
					type: 'Feature',
					properties: {
						team: team.id,
						teamName: team.name,
						name,
						manual: false,
						km2: Math.round(km2 * 10) / 10,
					},
					geometry: { type: 'MultiPolygon', coordinates: polygons },
				})
			} catch (error) {
				missing.push(`${team.name}: ${name} (${error.message})`)
			}
		}
	}),
)
features.sort(
	(a, b) =>
		b.properties.manual - a.properties.manual ||
		a.properties.km2 - b.properties.km2 ||
		(a.properties.teamName < b.properties.teamName ? -1 : 1),
)
fs.writeFileSync(out, JSON.stringify({ type: 'FeatureCollection', features }))
console.log(
	`${features.length} areas of ${new Set(features.map((f) => f.properties.team)).size} teams, ${(fs.statSync(out).size / 1e6).toFixed(1)} MB`,
)
if (missing.length) console.log(`Without borders:\n  ${missing.join('\n  ')}`)
const shared = Map.groupBy(
	features.filter((f) => !f.properties.manual),
	(f) => f.properties.name,
)
for (const [name, list] of shared)
	if (new Set(list.map((f) => f.properties.team)).size > 1)
		console.log(
			`${name} is claimed by ${[...new Set(list.map((f) => f.properties.teamName))].join(' and ')}; the first one wins`,
		)
