import fsp from 'node:fs/promises'
import path from 'node:path'
import { BTE_PROJECTION } from 'bte-projection'
import type { Claim, Result } from './search.ts'

/** Blocks per side of a cell and of one bit in its footprint. TileFiles.java writes both. */
const CELL = 4096
const TILE = 128
/** Names that say something: no addresses, numbers or grids for plots. */
const NAMED = /^(?!.*(?:\bplots?\b|plotgebiet|\bclaim\b|spawn|test))\p{L}[^,;_/\d]{2,29}$/iu
/** With this many finished builds, those still being built are left out. */
const ENOUGH = 12

/** Tests whether something was converted at a place, for the worlds on the map now. */
export async function convertedLand(tiles: string): Promise<(lon: number, lat: number) => boolean> {
	const read = async (file: string) => JSON.parse(await fsp.readFile(path.join(tiles, file), 'utf8'))
	const cells = new Map<string, { x: number; z: number; footprint: Buffer }[]>()
	const square = (x: number, z: number) => `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`
	for (const { uri } of (await read('manifest.json')).groups)
		for (const {
			origin: [x, z],
			footprint,
		} of (await read(uri)).cells) {
			const cell = { x, z, footprint: Buffer.from(footprint, 'base64') }
			// worlds can be shifted, and then a cell lies in up to four squares
			for (const key of new Set([
				square(x, z),
				square(x + CELL - 1, z),
				square(x, z + CELL - 1),
				square(x + CELL - 1, z + CELL - 1),
			]))
				cells.set(key, [...(cells.get(key) ?? []), cell])
		}
	return (lon, lat) => {
		let p: { x: number; y: number }
		try {
			p = BTE_PROJECTION.fromGeo({ lon, lat })
		} catch {
			return false
		}
		return (cells.get(square(p.x, p.y)) ?? []).some((c) => {
			const x = Math.floor((p.x - c.x) / TILE)
			const z = Math.floor((p.y - c.z) / TILE)
			const n = CELL / TILE
			const i = z * n + x
			return x >= 0 && z >= 0 && x < n && z < n && ((c.footprint[i >> 3] >> (i & 7)) & 1) === 1
		})
	}
}

/** Builds worth a visit that are on the map: the best of every city first, then the second best of each. */
export function showcase(claims: Iterable<Claim>, there: (lon: number, lat: number) => boolean, limit = 500): Result[] {
	let found = [...claims].filter(
		(c) => NAMED.test(c.name) && c.name !== c.city && (c.finished || c.buildings > 0) && there(c.lon, c.lat),
	)
	const finished = found.filter((c) => c.finished)
	if (finished.length >= ENOUGH) found = finished
	const worth = (c: Claim) => (c.finished ? 1e9 : 0) + (c.photos ? 1e6 : 0) + c.buildings
	const cities = new Map<string, number>()
	const seen = new Set<string>()
	return found
		.sort((a, b) => worth(b) - worth(a))
		.filter((c) => {
			const key = `${c.name}\n${c.city}`
			return !seen.has(key) && seen.add(key)
		})
		.map((claim) => {
			const turn = cities.get(claim.city) ?? 0
			cities.set(claim.city, turn + 1)
			return { claim, turn }
		})
		.sort((a, b) => a.turn - b.turn)
		.slice(0, limit)
		.map(({ claim: c }) => ({
			// some cities have their name in two languages
			kind: 'claim',
			name: c.name,
			detail: c.city.split(' - ')[0],
			lon: c.lon,
			lat: c.lat,
			size: Math.round(Math.min(1500, Math.max(60, Math.sqrt(c.area)))),
		}))
}
