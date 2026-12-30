// Makes the list of towns, regions and countries that visitors can search. Run once, or again for newer data: node src/build-places.ts [CACHE_FOLDER]
import fs from 'node:fs'
import path from 'node:path'
import { gzipSync, inflateRawSync } from 'node:zlib'
import { searchText } from './search.ts'

const SOURCE = 'https://download.geonames.org/export/dump/'
const out = path.join(
	path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '../../../data/cache')),
	'places.gz',
)

async function download(name: string): Promise<Buffer> {
	const r = await fetch(SOURCE + name)
	if (!r.ok) throw new Error(`${name}: ${r.status}`)
	return Buffer.from(await r.arrayBuffer())
}

/** Unpacks the first file of a zip archive. */
function unzip(zip: Buffer): Buffer {
	const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
	const entry = zip.readUInt32LE(end + 16)
	if (zip.readUInt16LE(entry + 10) !== 8) throw new Error('Unexpected zip compression')
	const size = zip.readUInt32LE(entry + 20)
	const local = zip.readUInt32LE(entry + 42)
	const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
	return inflateRawSync(zip.subarray(start, start + size))
}

const [zip, regionFile, countryFile] = await Promise.all([
	download('cities1000.zip'),
	download('admin1CodesASCII.txt'),
	download('countryInfo.txt'),
])
const regions = new Map(
	regionFile
		.toString()
		.split('\n')
		.map((l) => l.split('\t'))
		.map((f) => [f[0], f[1]]),
)
const countries = new Intl.DisplayNames('en', { type: 'region' })
const rows = unzip(zip)
	.toString()
	.split('\n')
	.filter(Boolean)
	.map((l) => l.split('\t'))
const countryName = (code: string, names = countries) => {
	try {
		return names.of(code) ?? code
	} catch {
		return code // not a region code
	}
}
interface Entry {
	people: number
	line: string
}
const entries: Entry[] = rows
	.filter((f) => f[7] !== 'PPLX') // parts of a town, which often repeat its name
	.map((f) => {
		// codes of airports and stations are left out: "MUN" is not Munich
		const [, name, ascii, others, lat, lon] = f
		const region = regions.get(`${f[8]}.${f[10]}`) ?? ''
		const detail = [region === name ? '' : region, countryName(f[8])].filter(Boolean).join(', ')
		return {
			people: Number(f[14]),
			line: [
				name,
				detail,
				lon,
				lat,
				f[14],
				'T',
				searchText(
					[name, ascii],
					others.split(',').filter((n) => !/^[A-Z]{3,4}$/.test(n)),
					`${detail} ${f[8]}`,
				),
			].join('\t'),
		}
	})

/** Countries and regions come without a position, so it is worked out from their towns; the map looks up the real outline when one is chosen. */
function areaEntry(
	code: 'C' | 'R',
	towns: string[][],
	names: string[],
	others: string[],
	detail: string,
	extra: string,
	people?: number,
): Entry {
	const total = towns.reduce((n, f) => n + Number(f[14]) + 1, 0)
	const mean = (i: number) => towns.reduce((n, f) => n + Number(f[i]) * (Number(f[14]) + 1), 0) / total
	const spread = (i: number) => {
		const all = towns.map((f) => Number(f[i])).sort((a, b) => a - b)
		return all[Math.floor(all.length * 0.97)] - all[Math.floor(all.length * 0.03)]
	}
	const lat = mean(4)
	const size = Math.round(
		Math.min(
			5_000_000,
			Math.max(20_000, 111_000 * Math.max(spread(4), spread(5) * Math.cos((lat * Math.PI) / 180))),
		),
	)
	return {
		people: people ?? total,
		line: [
			names[0],
			detail,
			mean(5).toFixed(4),
			lat.toFixed(4),
			size,
			code,
			searchText(names, others, `${detail} ${extra}`),
		].join('\t'),
	}
}
const languages = [
	'nl',
	'fr',
	'de',
	'es',
	'it',
	'pt',
	'pl',
	'cs',
	'da',
	'sv',
	'nb',
	'fi',
	'hu',
	'ro',
	'tr',
	'el',
	'ru',
	'uk',
	'ar',
	'he',
	'fa',
	'hi',
	'zh',
	'ja',
	'ko',
	'vi',
	'id',
].map((l) => new Intl.DisplayNames(l, { type: 'region' }))
const byCountry = Map.groupBy(rows, (f) => f[8])
const byRegion = Map.groupBy(rows, (f) => `${f[8]}.${f[10]}`)
for (const f of countryFile
	.toString()
	.split('\n')
	.filter((l) => l && l[0] !== '#')
	.map((l) => l.split('\t'))) {
	const towns = byCountry.get(f[0])
	if (towns)
		entries.push(
			areaEntry(
				'C',
				towns,
				[countryName(f[0]), f[4]],
				languages.map((l) => countryName(f[0], l)),
				'',
				f[0],
				Number(f[7]),
			),
		)
}
for (const [code, name] of regions) {
	const towns = byRegion.get(code)
	if (towns && name)
		entries.push(
			areaEntry(
				'R',
				towns,
				[name, name.replace(/ (Region|Province|Oblast|County|State)$/i, '')],
				[],
				countryName(code.split('.')[0]),
				code.split('.')[0],
			),
		)
}
const lines = entries.sort((a, b) => b.people - a.people).map((e) => e.line)
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(`${out}.tmp`, gzipSync(lines.join('\n')))
fs.renameSync(`${out}.tmp`, out)
console.log(`${out}: ${lines.length} towns, regions and countries, ${(fs.statSync(out).size / 1e6).toFixed(1)} MB`)
