import { gzip, inflateSync } from 'node:zlib'
import { promisify } from 'node:util'

/** Side of a ground tile in pixels. */
const SIZE = 256
const pack = promisify(gzip)

/** Reads elevation pictures and skins: any PNG that is not interlaced. Pixels of fewer than 8 bits stay packed, and colours of a palette stay numbers. */
export function decodePng(file: Uint8Array): {
	data: Uint8Array
	channels: number
	width: number
	height: number
	bits: number
	type: number
	palette?: Uint8Array
	alpha?: Uint8Array
} {
	const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
	const parts: Uint8Array[] = []
	let width = 0
	let height = 0
	let channels = 0
	let bits = 0
	let colors = 0
	let palette: Uint8Array | undefined
	let alpha: Uint8Array | undefined
	for (let at = 8; at + 12 <= file.length;) {
		const length = view.getUint32(at)
		const type = String.fromCharCode(...file.subarray(at + 4, at + 8))
		const body = file.subarray(at + 8, at + 8 + length)
		if (type === 'IHDR') {
			width = view.getUint32(at + 8)
			height = view.getUint32(at + 12)
			bits = body[8]
			colors = body[9]
			channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colors] ?? 0
			if (!(bits === 8 || (bits < 8 && channels === 1)) || !channels || body[12] || width * height > 1 << 24)
				throw new Error('This kind of PNG is not supported')
		} else if (type === 'PLTE') palette = body
		else if (type === 'tRNS') alpha = body
		else if (type === 'IDAT') parts.push(body)
		at += length + 12
	}
	const raw = inflateSync(Buffer.concat(parts))
	const row = Math.ceil((width * channels * bits) / 8)
	const data = new Uint8Array(row * height)
	for (let y = 0; y < height; y++) {
		const filter = raw[y * (row + 1)]
		const from = y * (row + 1) + 1
		const to = y * row
		for (let i = 0; i < row; i++) {
			const left = i >= channels ? data[to + i - channels] : 0
			const up = y ? data[to + i - row] : 0
			const corner = y && i >= channels ? data[to + i - row - channels] : 0
			let guess = 0
			if (filter === 1) guess = left
			else if (filter === 2) guess = up
			else if (filter === 3) guess = (left + up) >> 1
			else if (filter === 4) {
				const p = left + up - corner
				const a = Math.abs(p - left)
				const b = Math.abs(p - up)
				const c = Math.abs(p - corner)
				guess = a <= b && a <= c ? left : b <= c ? up : corner
			}
			data[to + i] = raw[from + i] + guess
		}
	}
	return { data, channels, width, height, bits, type: colors, palette, alpha }
}

/** Metres per height step: about a 25th of the size of a pixel, but blocks never need less than half a metre. */
export const heightStep = (z: number) => Math.min(8, Math.max(0.5, 2 ** (11 - z)))

/**
 * Joins the heights and the land cover of one map tile into one small file. Layout before gzip:
 * the height step (float32, little-endian), then 256 x 256 bytes each of the high and the low half of the heights, and of the cover classes.
 * A height is stored as the difference to what its neighbours suggest, in steps, counted from 500 m below the sea.
 */
export async function packGround(z: number, png: Uint8Array, cover: Uint8Array): Promise<Uint8Array> {
	const { data, channels, width, height } = decodePng(png)
	const n = SIZE * SIZE
	const step = heightStep(z)
	if (width !== SIZE || height !== SIZE) throw new Error(`The elevation is ${width} x ${height} pixels`)
	const out = new Uint8Array(4 + 3 * n)
	const steps = new Int32Array(n)
	new DataView(out.buffer).setFloat32(0, step, true)
	for (let i = 0; i < n; i++) {
		// the sea floor is never shown
		const metres = Math.max(
			-500,
			data[i * channels] * 256 + data[i * channels + 1] + data[i * channels + 2] / 256 - 32768,
		)
		steps[i] = cover[i] === 0 && metres < 0 ? 500 / step : Math.round((metres + 500) / step)
	}
	for (let i = 0; i < n; i++) {
		const x = i % SIZE
		const left = x ? steps[i - 1] : 0
		const up = i >= SIZE ? steps[i - SIZE] : 0
		const corner = x && i >= SIZE ? steps[i - SIZE - 1] : 0
		const d = ((steps[i] - (i < SIZE ? left : x ? left + up - corner : up)) << 16) >> 16
		const zigzag = (d << 1) ^ (d >> 31)
		out[4 + i] = zigzag >> 8
		out[4 + n + i] = zigzag
	}
	out.set(cover, 4 + 2 * n)
	return pack(out, { level: 6 }) // 9 takes nine times as long and saves 3%
}
