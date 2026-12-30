import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { TeamAreas } from '../src/areas.ts'
import { indexClaims, normalise, readClaims, search, SearchIndex, searchText, type Result } from '../src/search.ts'

const place = (name: string, detail: string): Result => ({ kind: 'place', name, detail, lon: 0, lat: 0, size: 1 })
const towns: [string, string, string[]][] = [
	['Paris', 'Île-de-France, France', ['Parijs']],
	['New York City', 'New York, United States', ['New York']],
	['York', 'England, United Kingdom', []],
	['Parintins', 'Amazonas, Brazil', []],
	['Paris', 'Texas, United States', []],
	['Málaga', 'Andalusia, Spain', []],
	['東京', 'Japan', ['Tokyo', 'Москва тест']],
]
const places = new SearchIndex(
	towns.map(([n, d]) => place(n, d)),
	towns.map(([n, d, o]) => searchText([n], o, d)),
)
const names = (q: string, claims?: SearchIndex) =>
	search(places, claims, q).map((r) => `${r.name}/${r.detail.split(',')[0]}`)

test('ignores accents, case and punctuation', () => {
	assert.equal(normalise(" Łódź-Straße  d'Arc "), 'lodz strasse d arc')
	assert.deepEqual(names('MALAGA'), ['Málaga/Andalusia'])
	assert.deepEqual(names('東'), ['東京/Japan'])
	assert.deepEqual(names('москва'), ['東京/Japan'])
})

test('puts full names first, then beginnings, then other words', () => {
	assert.deepEqual(names('paris'), ['Paris/Île-de-France', 'Paris/Texas'])
	assert.deepEqual(names('pari'), ['Paris/Île-de-France', 'Parintins/Amazonas', 'Paris/Texas'])
	assert.deepEqual(names('parij'), ['Paris/Île-de-France'])
	assert.deepEqual(names('france'), ['Paris/Île-de-France'])
	assert.deepEqual(names('york'), ['York/England', 'New York City/New York'])
	assert.deepEqual(names('paris tex'), ['Paris/Texas'])
	assert.deepEqual(names('aris'), [])
	for (const q of ['', '  ', '\t\n', '%', "'"]) assert.deepEqual(names(q), [])
})

test('finds claims, but not those named like their city', () => {
	const claim = (id: string, name: string, extra = {}) => ({
		id,
		name,
		city: 'Paris',
		osmName: 'Rue de Rivoli, Paris',
		center: '2.33, 48.86',
		size: 100,
		active: true,
		buildings: 1,
		images: [],
		...extra,
	})
	const claims = readClaims(
		JSON.stringify([
			claim('a', 'Louvre'),
			claim('b', 'Louvre Est', { images: [{}] }),
			claim('c', 'paris'),
			claim('d', 'Louvre Old', { active: false }),
			claim('e', 'Louvre Lost', { center: 'x' }),
		]),
	)
	assert.deepEqual(
		claims.map((c) => c.id),
		['a', 'b', 'c'],
	)
	const index = indexClaims(claims)
	assert.deepEqual(names('louvre', index), ['Louvre/Paris', 'Louvre Est/Paris'])
	assert.deepEqual(names('rivoli louvre', index).sort(), ['Louvre Est/Paris', 'Louvre/Paris'])
	assert.deepEqual(names('rivoli', index), [])
	assert.deepEqual(names('paris', index).slice(0, 2), ['Paris/Île-de-France', 'Paris/Texas'])
})

test('the first area that holds a place owns it', () => {
	const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'areas-')), 'a.json')
	const square = (a: number, b: number) => [
		[a, a],
		[b, a],
		[b, b],
		[a, b],
		[a, a],
	]
	fs.writeFileSync(
		file,
		JSON.stringify({
			features: [
				{ properties: { team: 'city' }, geometry: { type: 'MultiPolygon', coordinates: [[square(4, 6)]] } },
				{
					properties: { team: 'country' },
					geometry: { type: 'MultiPolygon', coordinates: [[square(0, 10), square(1, 2)], [square(20, 21)]] },
				},
			],
		}),
	)
	const areas = new TeamAreas(file)
	assert.deepEqual(
		[
			[5, 5],
			[3, 3],
			[1.5, 1.5],
			[20.5, 20.5],
			[15, 15],
		].map(([x, y]) => areas.owner(x, y)),
		['city', 'country', undefined, 'country', undefined],
	)
})
