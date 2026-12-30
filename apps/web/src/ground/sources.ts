/** Heights and land cover, as the web server gives them for map tiles. */

export const SIZE = 256
/** Deepest map tiles with heights and land cover. */
export const DEEPEST = 13

export function remember<T>(limit: number, load: (key: string) => Promise<T>) {
	const known = new Map<string, Promise<T>>()
	return (key: string) => {
		let value = known.get(key)
		if (!value) {
			value = load(key)
			value.catch(() => known.delete(key))
			known.set(key, value)
			if (known.size > limit) known.delete(known.keys().next().value!)
		}
		return value
	}
}

export async function get(url: string) {
	const r = await fetch(url)
	if (!r.ok) throw new Error(`${url}: ${r.status}`)
	return r
}

export async function pixels(from: string | Response) {
	const image = await createImageBitmap(await (typeof from === 'string' ? await get(from) : from).blob(), {
		colorSpaceConversion: 'none',
		premultiplyAlpha: 'none',
	})
	const context = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true })!
	context.drawImage(image, 0, 0)
	return context.getImageData(0, 0, image.width, image.height)
}

/** Heights in metres and land cover classes of one map tile. apps/api/src/ground.ts describes the file. */
export interface Land {
	heights: Float32Array
	cover: Uint8Array
}
export const land = remember(60, async (key): Promise<Land> => {
	const file = await (await get(`/land/${key}`)).arrayBuffer()
	const n = SIZE * SIZE
	const bytes = new Uint8Array(file)
	const step = new DataView(file).getFloat32(0, true)
	const steps = new Int32Array(n)
	const heights = new Float32Array(n)
	for (let i = 0; i < n; i++) {
		const v = (bytes[4 + i] << 8) | bytes[4 + n + i]
		const x = i & 255
		const guess =
			i < SIZE
				? x
					? steps[i - 1]
					: 0
				: x
					? steps[i - 1] + steps[i - SIZE] - steps[i - SIZE - 1]
					: steps[i - SIZE]
		steps[i] = (guess + ((v >> 1) ^ -(v & 1))) & 65535
		heights[i] = steps[i] * step - 500
	}
	return { heights, cover: bytes.subarray(4 + 2 * n) }
})

/** Finds the source tile for a tile that may be deeper than the source goes. */
export function source(z: number, x: number, y: number, deepest = DEEPEST) {
	const shift = Math.max(0, z - deepest)
	const n = 2 ** shift
	return {
		key: `${z - shift}/${x >> shift}/${y >> shift}`,
		scale: 1 / n,
		left: ((x % n) / n) * SIZE,
		top: ((y % n) / n) * SIZE,
	}
}

/** Height between pixels. */
export function sample(h: Float32Array, x: number, y: number) {
	const u = Math.max(0, Math.min(255, x - 0.5))
	const v = Math.max(0, Math.min(255, y - 0.5))
	const c = Math.min(254, Math.floor(u))
	const r = Math.min(254, Math.floor(v))
	const a = u - c
	const b = v - r
	const i = r * SIZE + c
	return (h[i] * (1 - a) + h[i + 1] * a) * (1 - b) + (h[i + SIZE] * (1 - a) + h[i + SIZE + 1] * a) * b
}

export const lonOf = (z: number, x: number) => (x / 2 ** z) * 360 - 180
export const latOf = (z: number, y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI

/** Position from north to south on the map, from 0 to 1. */
export const mercator = (lat: number) => (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2

/** A square of ground as blocks, with holes where the builds are. */
