import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import type { Point } from '../src/borders.ts'
import { areaOf, bestMatch, Busy, Geocoder, type Found } from '../src/geocoder.ts'

const square = (x: number, y: number, size: number): Point[] => [
	[x, y],
	[x + size, y],
	[x + size, y + size],
	[x, y + size],
	[x, y],
]
const found = (
	name: string,
	addresstype: string,
	x: number,
	y: number,
	size: number,
	extra: Partial<Found> = {},
): Found => ({
	osm_type: 'relation',
	osm_id: 7,
	lat: String(y + size / 2),
	lon: String(x + size / 2),
	category: 'boundary',
	type: 'administrative',
	addresstype,
	name,
	display_name: `${name}, Belgium`,
	address: { state: 'Flanders', country: 'Belgium' },
	boundingbox: [y, y + size, x, x + size].map(String) as [string, string, string, string],
	geojson: { type: 'Polygon', coordinates: [square(x, y, size)] },
	...extra,
})

test('a town is matched with the town, and a region with the region', () => {
	const town = found('Ghent', 'city', 3.6, 51, 0.2)
	const district = found('Gent', 'county', 3.4, 50.9, 0.5)
	const other = found('Gent', 'city', 40, 10, 1)
	const hotel = found('Gent', 'city', 3.6, 51, 0.1, { category: 'tourism' })
	const all = [other, hotel, district, town]
	assert.equal(bestMatch(all, 'Gent', 3.7, 51.05, 25), town)
	assert.equal(bestMatch(all, 'Gent', 3.7, 51.05, 25, true), district)
	assert.equal(bestMatch(all, 'Gent', -60, 0, 25), undefined)
	assert.equal(bestMatch([district], 'Gent', 3.7, 51.05, 25), district)
})

test('an area is shown without its far islands, but they keep their outline', () => {
	const area = areaOf(
		found('France', 'country', 0, 40, 10, {
			geojson: {
				type: 'MultiPolygon',
				coordinates: [[square(0, 40, 10)], [square(12, 41, 3)], [square(-60, 0, 5)], [square(5, 30, 0.01)]],
			},
		}),
	)!
	assert.deepEqual(area.box, [0, 40, 15, 50])
	assert.equal(area.rings.length, 3) // the last is too small to be seen
	assert.deepEqual(area.rings[0], square(0, 40, 10).flat())
	assert.equal(area.osm, 'R7')
	assert.equal(area.type, 'Country')
	assert.equal(
		areaOf(found('Point', 'city', 0, 0, 1, { geojson: { type: 'Point', coordinates: [0, 0] } as never })),
		null,
	)
	assert.equal(areaOf(undefined), null)
})

test('questions wait for their turn, and too many are refused', async (t) => {
	const asked: { url: string; agent?: string; at: number }[] = []
	const street = (name: string) =>
		found(name, 'road', 4, 50, 0.01, {
			category: 'highway',
			type: 'residential',
			address: { road: name, city: 'Ghent', country: 'Belgium' },
			geojson: undefined,
		})
	const server = http
		.createServer((req, res) => {
			asked.push({ url: req.url!, agent: req.headers['user-agent'], at: performance.now() })
			res.end(
				JSON.stringify([
					street('Rue Neuve - Nieuwstraat'),
					street('Rue Neuve - Nieuwstraat'),
					{
						...found('', 'building', 4, 50, 0.0001),
						category: 'building',
						type: 'yes',
						address: { road: 'Veldstraat', house_number: '5', city: 'Ghent', country: 'Belgium' },
					},
				]),
			)
		})
		.listen(0, '127.0.0.1')
	await new Promise((resolve) => server.once('listening', resolve))
	t.after(() => server.close())
	const geocoder = new Geocoder(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, 'test/1', 60)
	const results = await Promise.allSettled(
		Array.from({ length: 14 }, (_, i) => geocoder.find(`street ${i}`, i ? undefined : [4, 50])),
	)
	assert.equal(results.filter((r) => r.status === 'rejected' && r.reason instanceof Busy).length, 2)
	assert.equal(asked.length, 12)
	for (let i = 1; i < asked.length; i++) assert.ok(asked[i].at - asked[i - 1].at > 50)
	assert.equal(asked[0].agent, 'test/1')
	assert.match(asked[0].url, /viewbox=3\.3/)
	assert.deepEqual(
		(results[0] as PromiseFulfilledResult<Awaited<ReturnType<Geocoder['find']>>>).value.map((r) => [
			r.kind,
			r.type,
			r.name,
			r.detail,
		]),
		[
			['street', 'Street', 'Rue Neuve', 'Ghent, Belgium'],
			['spot', 'Address', 'Veldstraat 5', 'Ghent, Belgium'],
		],
	)
})
