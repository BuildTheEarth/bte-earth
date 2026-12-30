import assert from 'node:assert/strict'
import test from 'node:test'
import { Countries } from '../src/countries.ts'

test('places are in the right country', () => {
	const countries = new Countries()
	const places: [string, number, number, string | undefined][] = [
		['Brussels', 4.35, 50.85, 'BE'],
		['Lille', 3.06, 50.63, 'FR'],
		['Maastricht', 5.69, 50.85, 'NL'],
		['San Marino', 12.45, 43.94, 'SM'],
		['Rome', 12.5, 41.9, 'IT'],
		['Maseru', 27.48, -29.31, 'LS'],
		['New York', -74, 40.71, 'US'],
		['Suva', 178.44, -18.14, 'FJ'],
		['Chukotka', -179, 67, 'RU'],
		['Anadyr', 177.5, 64.73, 'RU'],
		['Taveuni', -179.97, -16.85, 'FJ'],
		['McMurdo', 166.67, -77.85, 'AQ'],
		['Pristina', 21.16, 42.66, 'XK'],
		['Singapore', 103.85, 1.29, 'SG'],
		['Reykjavik', -21.9, 64.14, 'IS'],
		['Paris', 2.35, 48.86, 'FR'],
		['Cayenne', -52.3, 4.9, 'FR'],
		['Scheveningen pier', 4.279, 52.1185, 'NL'],
		['South Pole', 0, -89, 'AQ'],
		['Atlantic', -30, 30, undefined],
	]
	assert.deepEqual(
		places.map(([name, lon, lat]) => [name, countries.at(lon, lat)]),
		places.map(([name, , , code]) => [name, code]),
	)
})
