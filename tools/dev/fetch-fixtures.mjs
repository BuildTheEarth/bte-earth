// Downloads OpenStreetMap features and elevation for the test areas in fixture-areas.json.
// Usage: node fetch-fixtures.mjs [YYYYMMDD]   (date of a Protomaps daily build)
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import { PMTiles } from 'pmtiles'
import { VectorTile } from '@mapbox/vector-tile'
import * as PbfModule from 'pbf'
import bte from 'bte-projection'

const Pbf = PbfModule.PbfReader ?? PbfModule.default
const { BTE_PROJECTION } = bte
const build = process.argv[2] ?? new Date(Date.now() - 864e5).toISOString().slice(0, 10).replaceAll('-', '')
const out = fileURLToPath(new URL('../../data/fixtures/', import.meta.url))
const areas = JSON.parse(fs.readFileSync(new URL('fixture-areas.json', import.meta.url)))
const planet = new PMTiles(`https://build.protomaps.com/${build}.pmtiles`)
const LAYERS = ['buildings', 'roads', 'water', 'landuse', 'landcover', 'places']
const ELEVATION_ZOOM = 14
fs.mkdirSync(`${out}elevation`, { recursive: true })

const tileX = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z)
const tileY = (lat, z) => {
	const r = (lat * Math.PI) / 180
	return Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * 2 ** z)
}

for (const area of areas) {
	const c = BTE_PROJECTION.fromGeo({ lat: area.lat, lon: area.lon })
	const rx = Math.floor(c.x / 512 - (area.regions - 1) / 2)
	const rz = Math.floor(c.y / 512 - (area.regions - 1) / 2)
	const size = area.regions * 512
	const box = { minX: rx * 512, minZ: rz * 512, maxX: rx * 512 + size, maxZ: rz * 512 + size }
	const lons = []
	const lats = []
	for (const x of [box.minX - 32, box.maxX + 32])
		for (const y of [box.minZ - 32, box.maxZ + 32]) {
			const g = BTE_PROJECTION.toGeo({ x, y })
			lons.push(g.lon)
			lats.push(g.lat)
		}
	const [w, e, s, n] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)]

	const features = []
	const z = 15
	const jobs = []
	for (let x = tileX(w, z); x <= tileX(e, z); x++)
		for (let y = tileY(n, z); y <= tileY(s, z); y++) {
			jobs.push(
				planet.getZxy(z, x, y).then((tile) => {
					if (!tile) return
					const vt = new VectorTile(new Pbf(new Uint8Array(tile.data)))
					for (const layer of LAYERS) {
						const l = vt.layers[layer]
						for (let i = 0; l && i < l.length; i++) {
							const f = l.feature(i).toGeoJSON(x, y, z)
							const flat = JSON.stringify(f.geometry.coordinates)
								.match(/-?[\d.]+(e-?\d+)?/g)
								.map(Number)
							const hit = { w: 999, e: -999, s: 999, n: -999 }
							for (let k = 0; k < flat.length; k += 2) {
								hit.w = Math.min(hit.w, flat[k])
								hit.e = Math.max(hit.e, flat[k])
								hit.s = Math.min(hit.s, flat[k + 1])
								hit.n = Math.max(hit.n, flat[k + 1])
							}
							if (hit.e < w || hit.w > e || hit.n < s || hit.s > n) continue
							const { kind, kind_detail, height, min_height, name, is_tunnel, is_bridge } = f.properties
							const round = (v) => (Array.isArray(v) ? v.map(round) : Math.round(v * 1e7) / 1e7)
							features.push({
								type: 'Feature',
								properties: {
									layer,
									kind,
									kind_detail,
									height,
									min_height,
									name,
									is_tunnel,
									is_bridge,
								},
								geometry: { type: f.geometry.type, coordinates: round(f.geometry.coordinates) },
							})
						}
					}
				}),
			)
		}
	for (let x = tileX(w, ELEVATION_ZOOM); x <= tileX(e, ELEVATION_ZOOM); x++)
		for (let y = tileY(n, ELEVATION_ZOOM); y <= tileY(s, ELEVATION_ZOOM); y++) {
			jobs.push(
				fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${ELEVATION_ZOOM}/${x}/${y}.png`).then(
					async (r) => {
						if (!r.ok) throw new Error(`elevation ${x}/${y}: ${r.status}`)
						fs.writeFileSync(
							`${out}elevation/${ELEVATION_ZOOM}_${x}_${y}.png`,
							Buffer.from(await r.arrayBuffer()),
						)
					},
				),
			)
		}
	await Promise.all(jobs)
	fs.writeFileSync(
		`${out}${area.id}.geojson`,
		JSON.stringify({ type: 'FeatureCollection', id: area.id, name: area.name, box, features }),
	)
	const counts = {}
	for (const f of features) counts[f.properties.layer] = (counts[f.properties.layer] ?? 0) + 1
	console.log(area.id, box, counts)
}
