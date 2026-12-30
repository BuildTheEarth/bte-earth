import assert from 'node:assert/strict'
import test from 'node:test'
import { packNames, packPlaces, packRoads, packSpots } from '../src/roads.ts'

/** A map tile with one layer of lines, written by hand. */
function tile(layer: string, features: { tags: Record<string, string>; line: [number, number][] }[]): Uint8Array {
	const varint = (n: number): number[] => (n < 128 ? [n] : [(n & 127) | 128, ...varint(n >>> 7)])
	const field = (id: number, bytes: number[]) => [(id << 3) | 2, ...varint(bytes.length), ...bytes]
	const text = (s: string) => [...Buffer.from(s)]
	const keys: string[] = []
	const values: string[] = []
	const zigzag = (n: number) => varint((n << 1) ^ (n >> 31))
	const index = (list: string[], s: string) => (list.includes(s) || list.push(s), list.indexOf(s))
	const body = features.flatMap(({ tags, line }) => {
		let [x, y] = [0, 0]
		const move = ([a, b]: [number, number]) => {
			const out = [...zigzag(a - x), ...zigzag(b - y)]
			;[x, y] = [a, b]
			return out
		}
		return field(2, [
			...field(
				2,
				Object.entries(tags).flatMap(([k, v]) => [...varint(index(keys, k)), ...varint(index(values, v))]),
			),
			3 << 3,
			line.length > 1 ? 2 : 1,
			...field(4, [
				(1 << 3) | 1,
				...move(line[0]),
				...(line.length > 1 ? [...varint(((line.length - 1) << 3) | 2), ...line.slice(1).flatMap(move)] : []),
			]),
		])
	})
	return Uint8Array.from(
		field(3, [
			...field(1, text(layer)),
			...body,
			...keys.flatMap((k) => field(3, text(k))),
			...values.flatMap((v) => field(4, field(1, text(v)))),
			5 << 3,
			...varint(4096),
			15 << 3,
			2,
		]),
	)
}
const read = (data: Uint8Array) => JSON.parse(Buffer.from(data).toString())

test('roads keep their kind and shape', () => {
	assert.deepEqual(
		read(
			packRoads(
				tile('transportation', [
					{
						tags: { class: 'primary' },
						line: [
							[-50, 10],
							[100, 10],
							[100, 300],
						],
					},
					{
						tags: { class: 'motorway', brunnel: 'tunnel' },
						line: [
							[0, 0],
							[50, 50],
						],
					},
					{
						tags: { class: 'path', brunnel: 'tunnel' },
						line: [
							[0, 0],
							[50, 50],
						],
					},
					{
						tags: { class: 'motorway_construction' },
						line: [
							[0, 0],
							[50, 50],
						],
					},
				]),
			),
		),
		[
			[2, -50, 10, 150, 0, 0, 290],
			[16, 0, 0, 50, 50],
		],
	)
})

test('names end at the edge, and big roads also have a number', () => {
	assert.deepEqual(
		read(
			packNames(
				tile('transportation_name', [
					{
						tags: { class: 'trunk', name: 'Rue de la Loi', ref: 'N3;E40' },
						line: [
							[-50, 10],
							[100, 10],
						],
					},
					{
						tags: { class: 'minor', name: 'Kerkstraat', ref: '12' },
						line: [
							[0, 0],
							[50, 50],
						],
					},
				]),
			),
		),
		[
			['Rue de la Loi', 1, 0, 0, 10, 100, 0],
			['N3', 1, 1, 0, 10, 100, 0],
			['Kerkstraat', 5, 0, 0, 0, 50, 50],
		],
	)
	assert.deepEqual(read(packNames(new Uint8Array())), [])
})

test('places come once, the important ones first, with their English name', () => {
	assert.deepEqual(
		read(
			packPlaces(
				tile('place', [
					{ tags: { class: 'village', name: 'Laarne', rank: '12' }, line: [[10, 20]] },
					{ tags: { class: 'city', name: 'Gent', name_en: 'Ghent', rank: '8' }, line: [[30, 40]] },
					{ tags: { class: 'town', name: 'Next door', rank: '1' }, line: [[-5, 40]] },
					{ tags: { class: 'continent', name: 'Europe', rank: '1' }, line: [[5, 40]] },
				]),
			),
		),
		[
			['Ghent', 2, 8, 30, 40],
			['Laarne', 4, 12, 10, 20],
		],
	)
})

test('landmarks are kept once, the most important first, without shops', () => {
	const poi = (name: string, kind: string, subclass: string, rank: string, at: [number, number] = [10, 20]) => ({
		tags: { name, class: kind, subclass, rank },
		line: [at],
	})
	assert.deepEqual(
		read(
			packSpots(
				tile('poi', [
					poi('Museum', 'museum', 'museum', '9'),
					poi('Central', 'railway', 'station', '2'),
					poi('Central', 'railway', 'station', '3', [15, 20]),
					poi('Loop', 'railway', 'subway', '1'),
					poi('Tram', 'railway', 'tram_stop', '1'),
					poi('Books', 'library', 'books', '1'),
					poi('Library', 'library', 'library', '30'),
					poi('Outside', 'museum', 'museum', '1', [5000, 20]),
					poi('', 'museum', 'museum', '1'),
				]),
			),
		),
		[
			['Loop', 4, 1, 10, 20],
			['Central', 3, 2, 10, 20],
			['Museum', 5, 9, 10, 20],
			['Library', 5, 30, 10, 20],
		],
	)
	assert.equal(
		read(
			packSpots(
				tile(
					'poi',
					Array.from({ length: 40 }, (_, i) => poi(`Museum ${i}`, 'museum', 'museum', '5')),
				),
			),
		).length,
		16,
	)
	assert.deepEqual(
		read(
			packSpots(
				tile('water_name', [
					{
						tags: { name: 'Long Lake', class: 'lake' },
						line: [
							[0, 0],
							[100, 100],
							[300, 100],
						],
					},
				]),
			),
		),
		[['Long Lake', 0, 20, 100, 100]],
	)
})
