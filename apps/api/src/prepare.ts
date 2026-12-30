// Makes the ground around all builds and claims ahead of time, so that the first visitor there does not wait for downloads.
// Can be stopped and started again: what exists is skipped. Usage: node prepare.ts [CACHE_DIR] [TILES_DIR]
import fs from 'node:fs'
import path from 'node:path'
import { download, FileCache } from './files.ts'
import { Land, landName } from './land.ts'
import { MAX_LEVEL } from './landcover.ts'
import { squaresOf, type Box } from './squares.ts'

const data = path.join(import.meta.dirname, '../../../data')
const files = new FileCache(path.resolve(process.argv[2] ?? process.env.CACHE_DIR ?? path.join(data, 'cache')))
const tiles = path.resolve(process.argv[3] ?? process.env.TILES_DIR ?? path.join(data, 'tiles'))
const land = new Land(files)

const boxes: Box[] = []
const around = (lon: number, lat: number, km: number): Box => {
	const y = km / 111.3
	const x = y / Math.max(0.1, Math.cos((lat * Math.PI) / 180))
	return [lon - x, lat - y, lon + x, lat + y]
}
const claims = await files.get('claims.geojson', 24, () =>
	download('https://api.buildtheearth.net/api/v1/claims/geojson', 120),
)
for (const { geometry } of JSON.parse(fs.readFileSync(path.join(files.folder, claims), 'utf8')).features) {
	const [lon, lat] = geometry.coordinates.flat(Infinity) as number[] // claims are small, so any corner will do
	boxes.push(around(lon, lat, 1))
}
const manifest = path.join(tiles, 'manifest.json')
if (fs.existsSync(manifest))
	for (const g of JSON.parse(fs.readFileSync(manifest, 'utf8')).groups)
		for (const c of JSON.parse(fs.readFileSync(path.join(tiles, g.uri), 'utf8')).cells)
			boxes.push(around(c.center[0], c.center[1], 3))

// the coarse levels first: everyone who flies somewhere needs those
let made = 0
let failed = 0
for (let z = 1; z <= MAX_LEVEL; z++) {
	const squares = new Map(boxes.flatMap((b) => squaresOf(b, z)).map((s) => [s.join(), s]))
	// neighbours in a row share downloads
	const missing = [...squares.values()]
		.filter(([x, y]) => !files.has(landName(z, x, y)))
		.sort((a, b) => (a[1] >> 3) - (b[1] >> 3) || a[0] - b[0])
	const total = missing.length
	const start = Date.now()
	let next = 0
	await Promise.all(
		Array.from({ length: 6 }, async () => {
			for (let s; (s = missing[next++]);)
				try {
					await land.get(z, ...s)
					if (++made % 1000 === 0) console.log(`  ${made} made`)
				} catch (error) {
					if (failed++ < 5) console.error(`${z}/${s}:`, error)
				}
		}),
	)
	console.log(
		`level ${z}: ${squares.size} squares, ${total} were missing, ${Math.round((Date.now() - start) / 1000)} s`,
	)
}
if (failed) {
	console.error(`${failed} squares failed. Run this again to retry them.`)
	process.exitCode = 1
}
