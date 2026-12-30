import fs from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { fromUrl, type GeoTIFF, type GeoTIFFImage } from 'geotiff'

/** ESA WorldCover 2021: 10 m land cover classes in files of 3 x 3 degrees. Nothing is stored for open ocean. */
const BUCKET = 'https://esa-worldcover.s3.eu-central-1.amazonaws.com'
const PREFIX = 'v200/2021/map/ESA_WorldCover_10m_2021_v200_'
export const FILE_DEGREES = 3
export const FILE_SIZE = 36000
export const SIZE = 256
export const MAX_LEVEL = 13
/** Up to this level everything comes from one picture of the whole planet, made by build-overview.ts. */
const OVERVIEW_LEVEL = 6
export const OVERVIEW_WIDTH = 14400
export const OVERVIEW_HEIGHT = 7200

/** "N48E003" for the file whose south-west corner is at the given degrees. */
export function fileName(lat: number, lon: number): string {
	return `${lat < 0 ? 'S' : 'N'}${String(Math.abs(lat)).padStart(2, '0')}${lon < 0 ? 'W' : 'E'}${String(Math.abs(lon)).padStart(3, '0')}`
}

export class LandCover {
	private readonly folder: string
	private overview?: Uint8Array
	private files?: Promise<Set<string>>
	private readonly blocks = new Map<string, Promise<Uint8Array>>()
	private readonly open = new Map<string, Promise<{ tiff: GeoTIFF; images: GeoTIFFImage[] }>>()

	constructor(folder: string) {
		this.folder = folder
	}

	get overviewFile() {
		return path.join(this.folder, 'landcover-overview.gz')
	}

	/** Names of all existing files; the list never changes for a published version. */
	list(): Promise<Set<string>> {
		return (this.files ??= this.loadList().catch((error) => {
			this.files = undefined
			throw error
		}))
	}

	private async loadList(): Promise<Set<string>> {
		const cache = path.join(this.folder, 'landcover-files.json')
		if (fs.existsSync(cache)) return new Set(JSON.parse(fs.readFileSync(cache, 'utf8')))
		const names: string[] = []
		for (let token = ''; ;) {
			const r = await fetch(
				`${BUCKET}/?list-type=2&prefix=${PREFIX}${token && `&continuation-token=${encodeURIComponent(token)}`}`,
			)
			if (!r.ok) throw new Error(`Land cover list: ${r.status}`)
			const xml = await r.text()
			for (const m of xml.matchAll(/_v200_([NS]\d\d[EW]\d{3})_Map\.tif</g)) names.push(m[1])
			token = /<NextContinuationToken>([^<]+)</.exec(xml)?.[1] ?? ''
			if (!token) break
		}
		fs.mkdirSync(this.folder, { recursive: true })
		fs.writeFileSync(cache, JSON.stringify(names))
		return new Set(names)
	}

	/** All detail levels of one file, full size first. */
	private images(name: string) {
		let entry = this.open.get(name)
		if (!entry) {
			entry = (async () => {
				const tiff = await fromUrl(`${BUCKET}/${PREFIX}${name}_Map.tif`, {
					blockSize: 1 << 18,
					cacheSize: 24,
				} as object)
				const count = await tiff.getImageCount()
				return { tiff, images: await Promise.all(Array.from({ length: count }, (_, i) => tiff.getImage(i))) }
			})()
			entry.catch(() => this.open.delete(name))
			this.open.set(name, entry)
			if (this.open.size > 64) this.open.delete(this.open.keys().next().value!)
		}
		return entry
	}

	/**
	 * Reads part of a file. Positions are fractions of its width and height, counted from the north-west corner.
	 * @param step wanted size of a pixel, as a fraction of the file
	 */
	async read(name: string, x0: number, y0: number, x1: number, y1: number, step: number) {
		const { images } = await this.images(name)
		const image = images.filter((i) => 1 / i.getWidth() <= step * 1.01).at(-1) ?? images[0]
		const w = image.getWidth()
		const h = image.getHeight()
		const window = [
			Math.floor(x0 * w),
			Math.floor(y0 * h),
			Math.min(w, Math.floor(x1 * w) + 1),
			Math.min(h, Math.floor(y1 * h) + 1),
		]
		const [data] = (await image.readRasters({ window })) as unknown as [Uint8Array]
		return { data, w, h, left: window[0], top: window[1], width: window[2] - window[0] }
	}

	/** Class codes of one web map tile, 256 x 256. 0 = no data, which is open ocean or the far south. */
	async tile(z: number, x: number, y: number): Promise<Uint8Array> {
		if (z <= OVERVIEW_LEVEL + 2) return this.classes(z, x, y, SIZE)
		// reading 16 neighbours at once takes hardly longer than reading one, and the others are usually needed next
		const key = `${z}/${x >> 2}/${y >> 2}`
		const wide = SIZE * 4
		let block = this.blocks.get(key)
		if (!block) {
			block = this.classes(z - 2, x >> 2, y >> 2, wide)
			block.catch(() => this.blocks.delete(key))
		}
		this.blocks.delete(key)
		this.blocks.set(key, block) // the most recently used last
		if (this.blocks.size > 40) this.blocks.delete(this.blocks.keys().next().value!)
		const all = await block
		const out = new Uint8Array(SIZE * SIZE)
		for (let r = 0; r < SIZE; r++) {
			const from = ((y & 3) * SIZE + r) * wide + (x & 3) * SIZE
			out.set(all.subarray(from, from + SIZE), r * SIZE)
		}
		return out
	}

	/** Class codes of a web map tile with any number of pixels. */
	private async classes(z: number, x: number, y: number, size: number): Promise<Uint8Array> {
		const n = 2 ** z
		const out = new Uint8Array(size * size)
		const lons = Float64Array.from({ length: size }, (_, i) => ((x + (i + 0.5) / size) / n) * 360 - 180)
		const lats = Float64Array.from(
			{ length: size },
			(_, i) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + (i + 0.5) / size)) / n))) * 180) / Math.PI,
		)
		if (z <= OVERVIEW_LEVEL) {
			this.overview ??= gunzipSync(fs.readFileSync(this.overviewFile))
			for (let r = 0; r < size; r++) {
				const row = Math.floor(((90 - lats[r]) / 180) * OVERVIEW_HEIGHT) * OVERVIEW_WIDTH
				for (let c = 0; c < size; c++)
					out[r * size + c] = this.overview[row + Math.floor(((lons[c] + 180) / 360) * OVERVIEW_WIDTH)]
			}
			return out
		}
		const names = await this.list()
		const floor = (v: number) => Math.floor(v / FILE_DEGREES) * FILE_DEGREES
		const jobs: Promise<void>[] = []
		for (let lat = floor(lats[size - 1]); lat <= lats[0]; lat += FILE_DEGREES)
			for (let lon = floor(lons[0]); lon <= lons[size - 1]; lon += FILE_DEGREES) {
				const name = fileName(lat, lon)
				if (!names.has(name)) continue
				const cols: [number, number][] = []
				const rows: [number, number][] = []
				lons.forEach((v, i) => {
					if (v >= lon && v < lon + FILE_DEGREES) cols.push([i, (v - lon) / FILE_DEGREES])
				})
				lats.forEach((v, i) => {
					if (v >= lat && v < lat + FILE_DEGREES) rows.push([i, 1 - (v - lat) / FILE_DEGREES])
				})
				if (!cols.length || !rows.length) continue
				jobs.push(
					this.read(
						name,
						cols[0][1],
						rows[0][1],
						cols.at(-1)![1],
						rows.at(-1)![1],
						360 / n / size / FILE_DEGREES,
					).then((p) => {
						for (const [r, fy] of rows)
							for (const [c, fx] of cols)
								out[r * size + c] =
									p.data[
										(Math.min(p.h - 1, Math.floor(fy * p.h)) - p.top) * p.width +
											Math.floor(fx * p.w) -
											p.left
									]
					}),
				)
			}
		await Promise.all(jobs)
		return out
	}
}
