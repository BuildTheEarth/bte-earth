import { gunzipSync } from 'node:zlib'
import { decodePng } from './ground.ts'

/** Part of a skin with the head, in pixels; the right half is what is worn over it. */
export const HEAD_WIDTH = 64
export const HEAD_HEIGHT = 16
export const HEAD_BYTES = HEAD_WIDTH * HEAD_HEIGHT * 4

/** Names of the pictures on the heads in a converted tile, which TileWriter.java writes at its end. */
export function headNames(file: Uint8Array): string[] {
	const tile = gunzipSync(file)
	if (tile.toString('latin1', 0, 4) !== 'BTE5') return []
	const end = tile.length - 4
	const count = tile.readUInt32LE(end)
	const names: string[] = []
	if (count * 64 > end) throw new Error('The tile is damaged')
	for (let at = end - count * 64; at < end; at += 64) names.push(tile.toString('latin1', at, at + 64).trimEnd())
	if (!names.every((n) => /^[0-9a-f]{1,64}$/.test(n))) throw new Error('The tile names impossible pictures')
	return names
}

/** Cuts the head out of a skin, as RGBA. */
export function headOf(skin: Uint8Array): Uint8Array {
	const { data, channels, width, height, bits, type, palette, alpha } = decodePng(skin)
	const out = new Uint8Array(HEAD_BYTES)
	if (width < HEAD_WIDTH || width % HEAD_WIDTH || height < width / 2)
		throw new Error(`A picture of ${width} x ${height} is not a skin`)
	const scale = width / HEAD_WIDTH
	const row = Math.ceil((width * channels * bits) / 8)
	let holes = false
	for (let y = 0; y < HEAD_HEIGHT; y++)
		for (let x = 0; x < HEAD_WIDTH; x++) {
			const from = y * scale * row
			const bit = x * scale * channels * bits
			const at = from + (bit >> 3)
			const to = (y * HEAD_WIDTH + x) * 4
			const v = bits === 8 ? data[at] : (data[at] >> (8 - bits - (bit & 7))) & ((1 << bits) - 1)
			if (type === 3) {
				if (!palette) throw new Error('The palette is missing')
				out.set([palette[v * 3], palette[v * 3 + 1], palette[v * 3 + 2], alpha?.[v] ?? 255], to)
			} else {
				const gray = Math.round((v * 255) / ((1 << bits) - 1))
				out.set(channels < 3 ? [gray, gray, gray] : data.subarray(at, at + 3), to)
				out[to + 3] = channels === 4 ? data[at + 3] : channels === 2 ? data[at + 1] : 255
			}
			if (x < HEAD_WIDTH / 2)
				out[to + 3] = 255 // the game ignores holes in the head itself
			else holes ||= out[to + 3] < 128
		}
	// old skins without holes have nothing on the head, however the unused part is filled
	if (!holes && height < width)
		for (let i = 0; i < HEAD_WIDTH * HEAD_HEIGHT; i++) if (i % HEAD_WIDTH >= HEAD_WIDTH / 2) out[i * 4 + 3] = 0
	return out
}

/** Lets only so many jobs run at the same time. */
export function limiter(most: number) {
	const waiting: (() => void)[] = []
	let running = 0
	return async <T>(job: () => Promise<T>): Promise<T> => {
		if (running >= most) await new Promise<void>((resolve) => waiting.push(resolve))
		else running++
		try {
			return await job()
		} finally {
			const next = waiting.shift()
			if (next)
				next() // takes over this place
			else running--
		}
	}
}
