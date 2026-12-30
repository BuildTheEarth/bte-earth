import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { BTE_PROJECTION } from 'bte-projection'
import type { Claim } from '../src/search.ts'
import { convertedLand, showcase } from '../src/showcase.ts'

const claim = (name: string, city: string, more: Partial<Claim> = {}): Claim => ({
	id: name,
	name,
	city,
	address: '',
	lon: 4,
	lat: 50,
	area: 10_000,
	buildings: 5,
	finished: true,
	photos: 0,
	...more,
})
const names = (claims: Claim[], there = (_lon: number, _lat: number) => true) =>
	showcase(claims, there).map((r) => r.name)

test('shows every city before a second build of one', () => {
	assert.deepEqual(
		names([
			claim('Small', 'A', { buildings: 1 }),
			claim('Large', 'A', { buildings: 9 }),
			claim('Other', 'B', { buildings: 2 }),
		]),
		['Large', 'Other', 'Small'],
	)
})

test('leaves out what is not on the map, addresses and plots', () => {
	assert.deepEqual(
		names(
			[
				claim('Atomium', 'A'),
				claim('Away', 'A', { lon: 9 }),
				claim('12 Main Street', 'A'),
				claim('Rue X, Brussels', 'A'),
				claim('Plot north', 'A'),
				claim('A', 'A'),
			],
			(lon) => lon < 5,
		),
		['Atomium'],
	)
})

test('shows unfinished builds only as long as few are finished', () => {
	const started = claim('Started', 'S', { finished: false })
	const empty = claim('Empty', 'E', { finished: false, buildings: 0 })
	assert.deepEqual(names([started, empty, claim('Done', 'D')]), ['Done', 'Started'])
	assert.ok(
		!names([started, ...Array.from({ length: 12 }, (_, i) => claim(`Done ${'abcdefghijkl'[i]}`, 'D'))]).includes(
			'Started',
		),
	)
})

test('knows where worlds were converted, also shifted ones', async () => {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'showcase-'))
	const footprint = Buffer.alloc(128)
	const origin = [3_071_000, -5_229_000]
	footprint[(5 * 32 + 9) >> 3] |= 1 << ((5 * 32 + 9) & 7) // the tile 9 to the east and 5 to the south
	fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ groups: [{ uri: 'g.json' }] }))
	fs.writeFileSync(
		path.join(folder, 'g.json'),
		JSON.stringify({ cells: [{ origin, footprint: footprint.toString('base64') }] }),
	)
	const there = await convertedLand(folder)
	const at = (x: number, z: number) => {
		const { lon, lat } = BTE_PROJECTION.toGeo({ x: origin[0] + x * 128 + 64, y: origin[1] + z * 128 + 64 })
		return there(lon, lat)
	}
	assert.deepEqual(
		[at(9, 5), at(8, 5), at(9, 6), at(5, 9), at(-1, 5), there(0, 0)],
		[true, false, false, false, false, false],
	)
	fs.rmSync(folder, { recursive: true })
})
