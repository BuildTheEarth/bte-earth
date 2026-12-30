import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { contains, flatten, TeamAreas } from './areas.ts'
import { MAX_BORDER_LEVEL, packBorders } from './borders.ts'
import { download, FileCache } from './files.ts'
import { Countries } from './countries.ts'
import { answerName, Busy, Geocoder } from './geocoder.ts'
import { HEAD_BYTES, headNames, headOf, limiter } from './heads.ts'
import { Land, landName } from './land.ts'
import { MAX_LEVEL } from './landcover.ts'
import { MAX_ROAD_LEVEL, packNames, packPlaces, packRoads, packSpots } from './roads.ts'
import { indexClaims, loadPlaces, readClaims, search, type Claim, type Result, type SearchIndex } from './search.ts'
import { convertedLand, showcase } from './showcase.ts'
import { boxOfSquare, type Box } from './squares.ts'

const TYPES: Record<string, string> = {
	'.html': 'text/html',
	'.json': 'application/json',
	'.geojson': 'application/json',
	'.png': 'image/png',
	'.tile': 'application/octet-stream',
	'.js': 'text/javascript',
	'.css': 'text/css',
	'.wasm': 'application/wasm',
	'.xml': 'text/xml',
	'.jpg': 'image/jpeg',
	'.svg': 'image/svg+xml',
}
const FOREVER = 'public, max-age=31536000, immutable'
const DAY = 'public, max-age=86400'
/** For data that almost never changes. When its form changes, its address has to change as well, as browsers keep the old one. */
const MONTH = 'public, max-age=2592000'

const SMALLER = new Set(['.html', '.json', '.js', '.css', '.svg', '.xml', '.bin', '.wasm'])
const MAX_PACKED_FILE = 20 << 20
const MAX_PACKED = 200 << 20
const pack = promisify(gzip)

/** Compressed copies of files that are asked for often, the most recently used last. */
const packed = new Map<string, { etag: string; data: Promise<Buffer>; size: number }>()
let packedSize = 0

function packFile(file: string, etag: string, size: number): Promise<Buffer> {
	let entry = packed.get(file)
	if (entry) packed.delete(file)
	if (entry?.etag !== etag) {
		if (entry) packedSize -= entry.size
		const made = (entry = {
			etag,
			size: 0,
			data: fsp.readFile(file).then((data) => pack(data, { level: size > 1 << 20 ? 6 : 9 })),
		})
		made.data.then(
			(data) => {
				if (packed.get(file) === made) packedSize += made.size = data.length
				for (const [name, old] of packed) {
					if (packedSize <= MAX_PACKED) break
					packed.delete(name)
					packedSize -= old.size
				}
			},
			() => packed.get(file) === made && packed.delete(file),
		)
	}
	packed.set(file, entry)
	return entry.data
}

const accepts = (req: IncomingMessage) => /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))

/** Answers with a file. Browsers that already have this version only hear that. */
async function sendFile(
	req: IncomingMessage,
	res: ServerResponse,
	base: string,
	url: string,
	headers: Record<string, string> = {},
) {
	let name: string
	try {
		name = decodeURIComponent(url.split('?')[0])
	} catch {
		return fail(res, 400)
	}
	if (name.includes('\0')) return fail(res, 400)
	const file = path.normalize(path.join(base, name))
	if (!file.startsWith(base + path.sep)) return fail(res, 404)
	const handle = await fsp.open(file).catch((error) => {
		if (['ENOENT', 'ENOTDIR', 'EISDIR', 'ENAMETOOLONG'].includes(error.code)) return undefined
		throw error
	})
	if (!handle) return fail(res, 404)
	try {
		const info = await handle.stat()
		if (!info.isFile()) return fail(res, 404)
		const type = path.extname(file)
		const smaller =
			!headers['Content-Encoding'] && SMALLER.has(type) && info.size > 1000 && info.size < MAX_PACKED_FILE
		const etag = `W/"${Math.floor(info.mtimeMs / 1000).toString(36)}-${info.size.toString(36)}"`
		const all: Record<string, string | number> = {
			'Content-Type': TYPES[type] ?? 'application/octet-stream',
			ETag: etag,
			...(smaller && { Vary: 'Accept-Encoding' }),
			...headers,
		}
		if (req.headers['if-none-match'] === etag) {
			res.writeHead(304, all)
			return void res.end()
		}
		if (smaller && accepts(req)) {
			const data = await packFile(file, etag, info.size)
			res.writeHead(200, { ...all, 'Content-Encoding': 'gzip', 'Content-Length': data.length })
			return void res.end(data)
		}
		res.writeHead(200, { ...all, 'Content-Length': info.size })
		if (req.method === 'HEAD' || !info.size) return void res.end()
		if (info.size < 1 << 20) return void res.end(await handle.readFile()) // much less work than a stream
		// also closes the file when the visitor leaves halfway
		await pipeline(handle.createReadStream({ autoClose: false, end: info.size - 1 }), res).catch((error) => {
			if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error
		})
	} finally {
		await handle.close()
	}
}

/** Answers with text made for this visitor. */
async function sendJson(req: IncomingMessage, res: ServerResponse, text: string, cache = 'no-cache') {
	const headers = { 'Content-Type': 'application/json', 'Cache-Control': cache, Vary: 'Accept-Encoding' }
	if (text.length < 1000 || !accepts(req)) {
		res.writeHead(200, headers)
		return void res.end(text)
	}
	const data = await pack(text, { level: 5 })
	res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': data.length })
	res.end(data)
}

function fail(res: ServerResponse, status: number, text = '') {
	res.writeHead(status)
	res.end(text)
}

/** Size of the squares in which claims are sent, as a level of map tiles: about 25 km. The page asks for the same. */
const FEATURE_LEVEL = 10

/** What is used of a build team in the BTE API. */
interface ApiTeam {
	id: string
	name: string
	ip?: string | null
	version?: string | null
}

/** Points in lists of any depth, as in GeoJSON. */
type Nested = number[] | Nested[]

interface Feature {
	type: 'Feature'
	properties: Record<string, unknown>
	geometry: { type: string; coordinates: Nested }
}
interface Indexed {
	feature: Feature
	box: Box
}

const isPoint = (c: Nested): c is number[] => typeof c[0] === 'number'

function boxOf(feature: Feature): Indexed['box'] {
	const box: Indexed['box'] = [Infinity, Infinity, -Infinity, -Infinity]
	const visit = (c: Nested) => {
		if (!isPoint(c)) return c.forEach(visit)
		box[0] = Math.min(box[0], c[0])
		box[1] = Math.min(box[1], c[1])
		box[2] = Math.max(box[2], c[0])
		box[3] = Math.max(box[3], c[1])
	}
	visit(feature.geometry.coordinates)
	return box
}

export interface Folders {
	/** Converted worlds, written by the worker. */
	tiles: string
	/** Downloaded data that can be fetched again. */
	cache: string
	/** Most bytes that may be kept of what visitors looked at; optional. */
	cacheLimit?: number
	/** Address of the upload service's player list, such as http://127.0.0.1:8080/v1/players; optional. The list of warps is next to it. */
	players?: string
	/** Team areas made by tools/setup/build-areas.mjs; optional. */
	areas?: string
	/** The search for streets, addresses and outlines; without it, only our own lists are searched. */
	geocoder?: Geocoder
}

/** Everything the map page asks for, apart from the page itself. Calls next() for other addresses. */
export function createApp(folders: Folders) {
	const files = new FileCache(folders.cache)
	const land = new Land(files)
	const cached = files.get.bind(files)
	if (folders.cacheLimit) files.keepBelow(folders.cacheLimit)
	const collections = new Map<string, { time: number; features: Indexed[] }>()

	const mapTiles = new Map<string, Promise<Uint8Array>>()
	/** A map tile with OpenStreetMap data, from the free service of OpenFreeMap. The last few are remembered, because several files are made from one. */
	function mapTile(z: number, x: number, y: number): Promise<Uint8Array> {
		const key = `${z}/${x}/${y}`
		let tile = mapTiles.get(key)
		if (!tile) {
			mapTiles.set(
				key,
				(tile = (async () => {
					// the address changes with every weekly version
					const source = await cached('openfreemap.json', 24, () =>
						download('https://tiles.openfreemap.org/planet'),
					)
					const {
						tiles: [address],
					} = JSON.parse(await fsp.readFile(path.join(folders.cache, source), 'utf8'))
					return download(address.replace('{z}', z).replace('{x}', x).replace('{y}', y))
				})()),
			)
			tile.catch(() => mapTiles.delete(key))
			if (mapTiles.size > 30) mapTiles.delete(mapTiles.keys().next().value!)
		}
		return tile
	}

	/** What is sent of those map tiles. The number goes up when the form changes. */
	const MAPS: Record<
		string,
		{ folder: string; deepest: number; pack: (tile: Uint8Array, z: number, x: number, y: number) => Uint8Array }
	> = {
		borders: {
			folder: 'borders-1',
			deepest: MAX_BORDER_LEVEL,
			pack: (tile, z, x, y) => packBorders(z, x, y, tile),
		},
		roads: { folder: 'roads-1', deepest: MAX_ROAD_LEVEL, pack: packRoads },
		names: { folder: 'names-1', deepest: MAX_ROAD_LEVEL, pack: packNames },
		places: { folder: 'places-1', deepest: MAX_ROAD_LEVEL, pack: packPlaces },
		spots: { folder: 'spots-1', deepest: MAX_ROAD_LEVEL, pack: packSpots },
	}

	/** Squares that a visitor will ask for when zooming in, the newest last. */
	const ahead: [number, number, number][] = []
	let preparing = 0
	/** Visitors who are waiting for a square right now; they come first. */
	let visitors = 0
	/** Makes four neighbouring squares in quiet moments, because the first time takes up to seconds. */
	function prepare(z: number, x: number, y: number) {
		if (files.has(landName(z, x, y))) return
		for (let i = 0; i < 4; i++) ahead.push([z, x + (i & 1), y + (i >> 1)])
		ahead.splice(0, ahead.length - 200)
		for (; preparing < 4 && ahead.length; preparing++)
			(async () => {
				while (ahead.length) {
					if (visitors) await new Promise((resolve) => setTimeout(resolve, 100))
					else await land.get(...ahead.pop()!).catch(() => {}) // whoever needs it tries again and sees the error
				}
				preparing--
			})()
	}

	/** Remembers what was made from a file until the file changes. */
	function loaded<T>(make: (file: string) => T): (file: string) => T | undefined {
		let last: { file: string; time: number; value: T } | undefined
		return (file) => {
			if (!fs.existsSync(file)) return undefined
			const time = fs.statSync(file).mtimeMs
			if (last?.file !== file || last.time !== time) last = { file, time, value: make(file) }
			return last.value
		}
	}

	const places = loaded(loadPlaces)
	const areas = loaded((file) => new TeamAreas(file))
	const claimData = loaded((file): { byId: Map<string, Claim>; index: SearchIndex } => {
		const claims: Claim[] = JSON.parse(fs.readFileSync(file, 'utf8'))
		return { byId: new Map(claims.map((c) => [c.id, c])), index: indexClaims(claims) }
	})
	const teams = loaded(
		(file) =>
			new Map<string, { name: string; address: string; version: string }>(
				(JSON.parse(fs.readFileSync(file, 'utf8')) as ApiTeam[]).map((t) => [
					t.id,
					{
						name: String(t.name).trim(),
						address: /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?$/i.test(t.ip ?? '') ? t.ip! : '', // some teams have no server and list "-"
						version: /^\d[\w.+ -]{0,19}$/.test(t.version ?? '') ? t.version! : '',
					},
				]),
			),
	)
	const BTE = 'https://api.buildtheearth.net/api/v1/'

	/** Undefined if the BTE API is down and there is no copy yet: the rest of an answer is still useful. */
	async function optional<T>(
		name: string,
		maxAgeHours: number,
		make: () => Promise<Uint8Array>,
		load: (file: string) => T | undefined,
	): Promise<T | undefined> {
		try {
			return load(path.join(folders.cache, await cached(name, maxAgeHours, make)))
		} catch (error) {
			console.error(`Without ${name}:`, error)
			return undefined
		}
	}
	const claimDetails = () =>
		optional(
			'claim-details.json',
			6,
			async () =>
				Buffer.from(JSON.stringify(readClaims(Buffer.from(await download(`${BTE}claims`, 120)).toString()))),
			claimData,
		)

	/** Whose land a place is on, where to join them, and the claim there. */
	async function describe(lon: number, lat: number) {
		const owner = folders.areas && areas(folders.areas)?.owner(lon, lat)
		const [team, details, shapes] = await Promise.all([
			owner
				? optional('teams.json', 6, () => download(`${BTE}buildteams`), teams).then((t) => t?.get(owner))
				: undefined,
			claimDetails(),
			optional('claims.geojson', 1, () => download(`${BTE}claims/geojson`), readFeatures),
		])
		const claim = shapes?.find(
			({ feature, box }) =>
				lon >= box[0] &&
				lat >= box[1] &&
				lon <= box[2] &&
				lat <= box[3] &&
				contains(flatten(feature.geometry), lon, lat),
		)?.feature
		return {
			team: team ?? null,
			claim: claim
				? {
						name: details?.byId.get(String(claim.properties.id))?.name ?? '',
						finished: !!claim.properties.finished,
					}
				: null,
		}
	}

	let shown = { time: 0, results: Promise.resolve([] as Result[]) }
	/** Builds to suggest. Which ones there are changes slowly, and finding out means reading the lists of all worlds. */
	function suggestions(): Promise<Result[]> {
		if (Date.now() - shown.time > 10 * 60_000) {
			const results = Promise.all([claimDetails(), convertedLand(folders.tiles)]).then(([claims, there]) =>
				showcase(claims?.byId.values() ?? [], there),
			)
			const mine = (shown = { time: Date.now(), results })
			results.catch(() => (mine.time = 0))
		}
		return shown.results
	}

	let players = {
		time: 0,
		text: '{"players":[]}',
		packed: undefined as Promise<Buffer> | undefined,
		skins: new Set<string>(),
	}
	let asking: Promise<void> | undefined
	let countries: Countries | undefined

	/** The players online now. However many visitors ask, the upload service is asked at most once per second. */
	async function online() {
		if (folders.players && Date.now() - players.time > 1000) {
			asking ??= download(folders.players)
				.then((data) => {
					const list: { skin: string; lon: number; lat: number }[] = JSON.parse(
						Buffer.from(data).toString(),
					).players
					if (list.length) countries ??= new Countries()
					const text = JSON.stringify({
						players: list.map((p) => ({ ...p, country: countries!.at(p.lon, p.lat) })),
					})
					players = { time: Date.now(), text, packed: undefined, skins: new Set(list.map((p) => p.skin)) }
				})
				.finally(() => (asking = undefined))
			await asking
		}
		return players
	}

	let warps = { time: 0, text: '{"warps":[]}', packed: undefined as Promise<Buffer> | undefined }
	let askingWarps: Promise<void> | undefined

	/** The warps of all servers. They seldom change, so the last known ones are fine while the upload service is away. */
	async function allWarps() {
		if (folders.players && Date.now() - warps.time > 60_000) {
			askingWarps ??= download(new URL('warps', folders.players).href)
				.then((data) => {
					const text = Buffer.from(data).toString()
					if (!Array.isArray(JSON.parse(text).warps)) throw new Error('This is not a list of warps')
					warps = { time: Date.now(), text, packed: undefined }
				})
				.catch((error) => {
					if (!warps.time) throw error
					console.error(error)
					warps.time = Date.now() - 50_000 // again in 10 seconds
				})
				.finally(() => (askingWarps = undefined))
			await askingWarps
		}
		return warps
	}

	async function downloadSkin(hash: string): Promise<Uint8Array> {
		const data = await download(`https://textures.minecraft.net/texture/${hash}`)
		if (data.length > 200_000 || Buffer.from(data.subarray(1, 4)).toString() !== 'PNG')
			throw new Error(`Skin ${hash} is not a small PNG`)
		return data
	}

	const downloads = limiter(16)
	const usualHead = () =>
		fsp.readFile(path.join(folders.tiles, 'heads/player.bin')).catch(() => Buffer.alloc(HEAD_BYTES))
	/** The heads in a converted tile, one picture after the other. The game's usual player stands in for pictures that cannot be had. */
	async function heads(tile: string): Promise<{ data: Buffer; complete: boolean } | undefined> {
		const file = await fsp
			.readFile(path.join(folders.tiles, 'tiles', tile.slice(0, 3), `${tile}.tile`))
			.catch(() => undefined)
		const names = file && headNames(file)
		if (!names?.length) return undefined
		let failed = 0
		const pictures = await Promise.all(
			names.map(async (name) => {
				try {
					// the converter has those from the game, and gives them shorter names
					const picture =
						name.length === 20
							? await fsp.readFile(path.join(folders.tiles, 'heads', `${name}.bin`))
							: await fsp.readFile(
									path.join(
										folders.cache,
										await cached(`heads-1/${name.slice(0, 2)}/${name}.bin`, 1e6, () =>
											downloads(async () => {
												try {
													return headOf(await downloadSkin(name))
												} catch (error) {
													if (/: 404$/.test(String(error))) return usualHead() // does not exist any more
													throw error
												}
											}),
										),
									),
								)
					if (picture.length === HEAD_BYTES) return picture
				} catch (error) {
					if (!failed) console.error(`Heads of tile ${tile}:`, error)
				}
				failed++
				return usualHead()
			}),
		)
		return { data: await pack(Buffer.concat(pictures)), complete: !failed }
	}

	function readFeatures(file: string): Indexed[] {
		const time = fs.statSync(file).mtimeMs
		let entry = collections.get(file)
		if (entry?.time !== time) {
			entry = {
				time,
				features: JSON.parse(fs.readFileSync(file, 'utf8')).features.map((feature: Feature) => ({
					feature,
					box: boxOf(feature),
				})),
			}
			collections.set(file, entry)
		}
		return entry!.features
	}

	/** Sends the features that overlap a box as GeoJSON. */
	function sendFeatures(req: IncomingMessage, res: ServerResponse, [w, s, e, n]: Box, file: string) {
		const features = readFeatures(file)
			.filter(({ box }) => box[2] >= w && box[0] <= e && box[3] >= s && box[1] <= n)
			.map((i) => i.feature)
		return sendJson(req, res, JSON.stringify({ type: 'FeatureCollection', features }), 'public, max-age=1800')
	}

	async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
		// a path such as //host would otherwise be read as another server's address
		const url = new URL(`http://x${req.url!.startsWith('/') ? req.url : '/'}`)
		const p = url.pathname
		if (p.startsWith('/tiles/')) {
			// everything except the manifest has its content hash in the name
			await sendFile(req, res, folders.tiles, p.slice(6), {
				'Cache-Control': p === '/tiles/manifest.json' ? 'no-cache' : FOREVER,
				...(p.endsWith('.tile') && { 'Content-Encoding': 'gzip' }),
			})
			return true
		}
		const tile = /^\/land\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})$/.exec(p)
		if (tile) {
			const [z, x, y] = tile.slice(1).map(Number)
			if (z > MAX_LEVEL || x >= 2 ** z || y >= 2 ** z) return (fail(res, 404), true)
			visitors++
			const name = await land.get(z, x, y).finally(() => visitors--)
			if (z < MAX_LEVEL) prepare(z + 1, x * 2, y * 2)
			await sendFile(req, res, folders.cache, `/${name}`, { 'Content-Encoding': 'gzip', 'Cache-Control': MONTH })
			return true
		}
		const square = /^\/api\/(borders|roads|names|places|spots)\/(\d{1,2})\/(\d{1,5})\/(\d{1,5})$/.exec(p)
		if (square) {
			const { folder, deepest, pack } = MAPS[square[1]]
			const [z, x, y] = square.slice(2).map(Number)
			if (z > deepest || x >= 2 ** z || y >= 2 ** z) return (fail(res, 404), true)
			const name = await cached(`${folder}/${z}/${x}_${y}.json`, 24 * 60, async () =>
				pack(await mapTile(z, x, y), z, x, y),
			)
			await sendFile(req, res, folders.cache, `/${name}`, { 'Cache-Control': MONTH })
			return true
		}
		// always the same squares, so that browsers and a CDN can keep them
		const area = new RegExp(`^/api/claims/${FEATURE_LEVEL}/(\\d{1,4})/(\\d{1,4})$`).exec(p)
		if (area && (Number(area[1]) >= 2 ** FEATURE_LEVEL || Number(area[2]) >= 2 ** FEATURE_LEVEL))
			return (fail(res, 404), true)
		const box = area && boxOfSquare(FEATURE_LEVEL, Number(area[1]), Number(area[2]))
		if (box) {
			const name = await cached('claims.geojson', 1, () => download(`${BTE}claims/geojson`))
			await sendFeatures(req, res, box, path.join(folders.cache, name))
			return true
		}
		if (p === '/api/health') {
			const problems = await health()
			await sendJson(req, res, JSON.stringify({ problems }), 'no-store')
			return true
		}
		if (p === '/api/showcase') {
			await sendJson(req, res, JSON.stringify({ results: await suggestions() }), 'public, max-age=600')
			return true
		}
		if (p === '/api/search') {
			const query = (url.searchParams.get('q') ?? '').slice(0, 100)
			const results = search(places(path.join(folders.cache, 'places.gz')), (await claimDetails())?.index, query)
			await sendJson(req, res, JSON.stringify({ results }), 'public, max-age=3600')
			return true
		}
		if ((p === '/api/find' || p === '/api/area' || p.startsWith('/api/area/')) && folders.geocoder) {
			const { geocoder } = folders
			const text = (name: string) => (url.searchParams.get(name) ?? '').trim().slice(0, 150)
			const place = (name: string, limit: number) =>
				Math.max(-limit, Math.min(limit, parseFloat(url.searchParams.get(name) ?? '')))
			const json = (value: unknown) => Buffer.from(JSON.stringify(value))
			const [lon, lat] = [place('lon', 180), place('lat', 85)]
			const here = Number.isFinite(lon) && Number.isFinite(lat)
			let name: string
			let make: () => Promise<Uint8Array>
			if (p === '/api/find') {
				const query = text('q').toLowerCase().replace(/\s+/g, ' ')
				if (!query) return (fail(res, 400), true)
				// the same for everyone who looks at the same region
				const near: [number, number] | undefined = here ? [Math.round(lon), Math.round(lat)] : undefined
				name = `found-1/${answerName(query, ...(near ?? []))}.json`
				make = async () => json({ results: await geocoder.find(query, near) })
			} else {
				const osm = /^\/api\/area\/([RWN]\d{1,12})$/.exec(p)?.[1]
				const [title, detail] = [text('name'), text('detail')]
				if (!osm && !(p === '/api/area' && title && here)) return (fail(res, 400), true)
				const size = Math.max(0, Math.min(5e6, parseFloat(url.searchParams.get('size') ?? '') || 0))
				name = `areas-1/${osm ?? answerName(title, detail, lon, lat, size)}.json`
				make = async () =>
					json({
						area: osm ? await geocoder.area(osm) : await geocoder.areaNamed(title, detail, lon, lat, size),
					})
			}
			try {
				await sendFile(req, res, folders.cache, `/${await cached(name, 60 * 24, make)}`, {
					'Cache-Control': DAY,
				})
			} catch (error) {
				if (!(error instanceof Busy)) throw error
				res.setHeader('Retry-After', '5')
				fail(res, 503)
			}
			return true
		}
		if (p === '/api/place') {
			const lon = parseFloat(url.searchParams.get('lon') ?? '')
			const lat = parseFloat(url.searchParams.get('lat') ?? '')
			if (!(Math.abs(lon) <= 180 && Math.abs(lat) <= 90)) return (fail(res, 400, 'lon and lat required'), true)
			const answer = JSON.stringify(await describe(lon, lat))
			await sendJson(req, res, answer, 'public, max-age=3600')
			return true
		}
		if (p === '/api/players' || p === '/api/warps') {
			const now = p === '/api/players' ? await online() : await allWarps()
			const small = accepts(req) && now.text.length > 1000
			const data = small ? await (now.packed ??= pack(now.text, { level: 5 })) : now.text // the same for everyone
			res.writeHead(200, {
				'Content-Type': 'application/json',
				'Cache-Control': `public, max-age=${p === '/api/players' ? 1 : 60}`,
				Vary: 'Accept-Encoding',
				...(small && { 'Content-Encoding': 'gzip' }),
			})
			res.end(data)
			return true
		}
		const skin = /^\/api\/skin\/([0-9a-f]{1,64})$/.exec(p)?.[1]
		if (skin) {
			// only skins in use, so that nobody can fill the disk with others
			if (!(await online()).skins.has(skin)) return (fail(res, 404), true)
			await sendFile(
				req,
				res,
				folders.cache,
				`/${await cached(`skins/${skin}.png`, 1e6, () => downloadSkin(skin))}`,
				{ 'Cache-Control': MONTH },
			)
			return true
		}
		const headTile = /^\/api\/heads\/([0-9a-f]{20})$/.exec(p)?.[1]
		if (headTile) {
			const found = await heads(headTile)
			if (!found) return (fail(res, 404), true)
			res.writeHead(200, {
				'Content-Type': 'application/octet-stream',
				'Content-Encoding': 'gzip',
				'Content-Length': found.data.length,
				'Cache-Control': found.complete ? FOREVER : 'public, max-age=300',
			})
			res.end(found.data)
			return true
		}
		return false
	}

	/** What visitors are missing right now, in words for the people who run the map. */
	async function health(): Promise<string[]> {
		const problems: string[] = []
		const cache = (name: string) => path.join(folders.cache, name)
		if (!fs.existsSync(path.join(folders.tiles, 'manifest.json')))
			problems.push('There are no converted builds to show')
		if (!fs.existsSync(cache('landcover-overview.gz')))
			problems.push('The overview of the planet is missing: run "npm run overview"')
		if (!fs.existsSync(cache('places.gz'))) problems.push('Search has no towns: run "npm run places"')
		if (!folders.areas || !fs.existsSync(folders.areas))
			problems.push('Places show no build team: AREAS_FILE is missing')
		await describe(0, 0) // starts a refresh of whatever is outdated
		for (const name of ['claims.geojson', 'claim-details.json', ...(folders.areas ? ['teams.json'] : [])]) {
			const hours = fs.existsSync(cache(name))
				? (Date.now() - fs.statSync(cache(name)).mtimeMs) / 3.6e6
				: Infinity
			if (hours > 24)
				problems.push(
					`${name} could not be refreshed from the BTE API ${hours === Infinity ? 'yet' : `for ${Math.floor(hours)} hours`}`,
				)
		}
		if (!folders.players) problems.push('Players are not shown: PLAYERS_URL is not set')
		else await online().catch(() => problems.push('The list of players cannot be read'))
		return problems
	}

	// the team areas and claims take seconds to read: do that before the first visitor needs them
	if (folders.areas) setTimeout(() => describe(0, 0).catch((error) => console.error(error)))

	return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
		handle(req, res).then(
			(done) => done || next(),
			(error) => {
				console.error(req.url, error)
				if (res.headersSent) res.destroy()
				else fail(res, 502)
			},
		)
	}
}

export { fail, sendFile, DAY, FOREVER }
