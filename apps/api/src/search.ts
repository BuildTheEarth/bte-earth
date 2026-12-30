import fs from 'node:fs'
import { gunzipSync } from 'node:zlib'

export interface Result {
	kind: 'place' | 'claim' | 'area' | 'street' | 'spot'
	name: string
	detail: string
	lon: number
	lat: number
	/** Roughly how many metres across the thing is. */
	size: number
	/** Such as "Town", "Region" or "Museum". */
	type?: string
	/** For an area: its id in OpenStreetMap and what it covers. */
	osm?: string
	box?: [number, number, number, number]
}

const LETTERS: Record<string, string> = { ß: 'ss', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', æ: 'ae', œ: 'oe', ı: 'i' }

/** Lower case, without accents and punctuation, so that "Málaga" and "malaga" are the same. */
export function normalise(text: string): string {
	return text
		.normalize('NFKD')
		.toLowerCase()
		.replace(/\p{M}/gu, '')
		.replace(/[ßøłđðþæœı]/g, (c) => LETTERS[c])
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim()
}

const MAIN = '\x01'
const OTHER = '\t'

/** What a search looks through for one entry: its own names, those in other languages, then words that only help to narrow down. */
export function searchText(names: string[], others: string[], detail: string): string {
	const own = new Set(names.map(normalise).filter(Boolean))
	const rest = new Set(others.map(normalise).filter((n) => n && !own.has(n)))
	return `${[...own].map((n) => MAIN + n + OTHER).join('')}${[...rest].map((n) => OTHER + n + OTHER).join('')} ${normalise(detail)}`
}

/**
 * Finds entries by the start of their words. All texts are kept in one string, most important entry first,
 * so the first matches are the best ones and a search is a plain scan.
 */
export class SearchIndex {
	private readonly text: string
	private readonly starts: Uint32Array
	private readonly results: Result[]

	constructor(results: Result[], texts: string[]) {
		this.results = results
		this.starts = new Uint32Array(texts.length + 1)
		texts.forEach((t, i) => (this.starts[i + 1] = this.starts[i] + t.length + 1))
		this.text = Buffer.from(texts.join('\n') + '\n', 'utf16le').toString('utf16le') // one flat string
	}

	private entryAt(position: number): number {
		let low = 0
		let high = this.results.length - 1
		while (low < high) {
			const middle = (low + high + 1) >> 1
			if (this.starts[middle] <= position) low = middle
			else high = middle - 1
		}
		return low
	}

	/**
	 * Matches with a rank: 0 for a full name, 1 for the start of a name, 2 for the start of a name in another language, 3 for words anywhere.
	 * @param named whether at least one word must be in a name
	 */
	find(query: string, limit: number, named: boolean): { rank: number; result: Result }[] {
		const words = normalise(query).split(' ').filter(Boolean).slice(0, 8)
		const phrase = words.join(' ')
		if (!phrase) return []
		const longest = words.reduce((a, b) => (b.length > a.length ? b : a))
		const seen = new Set<string>()
		const out: { rank: number; result: Result }[] = []
		const scan = (needle: string, rank: number, accept: (entry: number, at: number) => boolean = () => true) => {
			for (let at = this.text.indexOf(needle); at >= 0 && out.length < limit;) {
				const entry = this.entryAt(at)
				const result = this.results[entry]
				const key = `${result.name}\n${result.detail}`
				if (!seen.has(key) && accept(entry, at)) {
					seen.add(key)
					out.push({ rank, result })
					at = this.text.indexOf(needle, this.starts[entry + 1])
				} else at = this.text.indexOf(needle, at + 1)
			}
		}
		const starts = (text: string, word: string) => [' ', MAIN, OTHER].some((before) => text.includes(before + word))
		const hasAllWords = (entry: number) => {
			const text = this.text.slice(this.starts[entry], this.starts[entry + 1])
			const nameEnd = text.lastIndexOf(OTHER) + 1
			return (
				words.every((w) => starts(text, w)) && (!named || words.some((w) => starts(text.slice(0, nameEnd), w)))
			)
		}
		scan(phrase + OTHER, 0, (_, at) => [MAIN, OTHER].includes(this.text[at - 1]))
		scan(MAIN + phrase, 1)
		scan(OTHER + phrase, 2)
		if (words.length > 1) for (const before of [MAIN, OTHER]) scan(before + longest, 3, hasAllWords)
		scan(` ${longest}`, 3, hasAllWords)
		return out
	}
}

const TYPES: Record<string, string> = { C: 'Country', R: 'Region', T: '' }

/** Reads the towns, regions and countries made by build-places.ts. */
export function loadPlaces(file: string): SearchIndex {
	const results: Result[] = []
	const texts: string[] = []
	for (const line of gunzipSync(fs.readFileSync(file)).toString().split('\n')) {
		if (!line) continue
		const [name, detail, lon, lat, population, code] = line.split('\t', 6)
		const known = code in TYPES
		const area = known && code !== 'T' // older files have no code, and only towns
		// of an area, the last number is how many metres it is across
		results.push({
			kind: 'place',
			name,
			detail,
			lon: Number(lon),
			lat: Number(lat),
			size: area
				? Number(population)
				: Math.round(Math.min(4000, Math.max(500, Math.sqrt(Number(population)) * 4))),
			...(area && { type: TYPES[code] }),
		})
		texts.push(
			line.slice(name.length + detail.length + lon.length + lat.length + population.length + 5 + (known ? 2 : 0)),
		)
	}
	return new SearchIndex(results, texts)
}

export interface Claim {
	id: string
	name: string
	city: string
	address: string
	lon: number
	lat: number
	area: number
	buildings: number
	finished: boolean
	photos: number
}

/** Keeps only what the map needs of the BTE API's claims. Claims named after nothing but their city cannot be told apart, but keep their name for the place card. */
export function readClaims(json: string): Claim[] {
	const claims: Claim[] = []
	for (const c of JSON.parse(json)) {
		const [lon, lat] = String(c.center).split(',').map(Number)
		if (!c.active || !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
			continue
		const text = (v: unknown, length: number) =>
			String(v ?? '')
				.replace(/\s+/g, ' ')
				.trim()
				.slice(0, length)
		claims.push({
			id: c.id,
			name: text(c.name, 100),
			city: text(c.city, 60),
			address: text(c.osmName, 200),
			lon,
			lat,
			area: Number(c.size) || 0,
			buildings: Number(c.buildings) || 0,
			finished: !!c.finished,
			photos: c.images?.length ?? 0,
		})
	}
	return claims
}

export function indexClaims(claims: Claim[]): SearchIndex {
	const worth = (c: Claim) => (c.photos ? 1e9 : 0) + (c.finished ? 1e6 : 0) + c.buildings
	const useful = claims
		.filter((c) => c.name && normalise(c.name) !== normalise(c.city))
		.sort((a, b) => worth(b) - worth(a))
	return new SearchIndex(
		useful.map((c) => ({
			kind: 'claim',
			name: c.name,
			detail: c.city,
			lon: c.lon,
			lat: c.lat,
			size: Math.round(Math.min(4000, Math.max(60, Math.sqrt(c.area)))),
		})),
		useful.map((c) => searchText([c.name], [], `${c.city} ${c.address}`)),
	)
}

/** The best results of both, better matches first and towns before claims. Neither can push the other out completely. */
export function search(
	places: SearchIndex | undefined,
	claims: SearchIndex | undefined,
	query: string,
	limit = 8,
): Result[] {
	const a = places?.find(query, limit, false) ?? []
	const b = claims?.find(query, limit, true) ?? []
	const half = Math.ceil(limit / 2)
	const fromB = Math.min(b.length, Math.max(limit - half, limit - a.length))
	return [...a.slice(0, limit - fromB), ...b.slice(0, fromB)].sort((x, y) => x.rank - y.rank).map((x) => x.result)
}
