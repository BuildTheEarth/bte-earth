import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deflateSync, gunzipSync } from 'node:zlib'
import { decodePng, heightStep, packGround } from '../src/ground.ts'

/** An RGB picture that uses every kind of PNG filter. */
function png(size: number, pixel: (x: number, y: number) => number[]) {
	const row = size * 3
	const plain = new Uint8Array(row * size)
	const raw = new Uint8Array((row + 1) * size)
	for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) plain.set(pixel(x, y), y * row + x * 3)
	for (let y = 0; y < size; y++) {
		const filter = (raw[y * (row + 1)] = y % 5)
		for (let i = 0; i < row; i++) {
			const at = (dx: number, dy: number) => (i - dx < 0 || y - dy < 0 ? 0 : plain[(y - dy) * row + i - dx])
			const a = at(3, 0)
			const b = at(0, 1)
			const c = at(3, 1)
			const p = a + b - c
			const near = [a, b, c].reduce((best, v) => (Math.abs(p - v) < Math.abs(p - best) ? v : best), a)
			raw[y * (row + 1) + 1 + i] = plain[y * row + i] - [0, a, b, (a + b) >> 1, near][filter]
		}
	}
	const chunk = (type: string, body: Uint8Array) => {
		const head = Buffer.alloc(8)
		head.writeUInt32BE(body.length)
		head.write(type, 4)
		return Buffer.concat([head, body, Buffer.alloc(4)])
	}
	const header = Buffer.alloc(13)
	header.writeUInt32BE(size)
	header.writeUInt32BE(size, 4)
	header.set([8, 2], 8)
	return {
		plain,
		file: Buffer.concat([
			Buffer.alloc(8),
			chunk('IHDR', header),
			chunk('IDAT', deflateSync(raw)),
			chunk('IEND', Buffer.alloc(0)),
		]),
	}
}

test('reads pictures with every filter', () => {
	const { plain, file } = png(16, (x, y) => [(x * 37) & 255, (x * y) & 255, (x + y * 91) & 255])
	assert.deepEqual(Buffer.from(decodePng(file).data), Buffer.from(plain))
})

test('packed ground gives the same heights and classes back', async () => {
	const metres = (x: number, y: number) => 1200 * Math.sin(x / 20) + 900 * Math.cos(y / 31) + (x === 7 ? 6000 : 0)
	const { file } = png(256, (x, y) => {
		const v = metres(x, y) + 32768
		return [v >> 8, v & 255, Math.floor((v % 1) * 256)]
	})
	const cover = Uint8Array.from({ length: 65536 }, (_, i) => (i % 11) * 10)
	const raw = gunzipSync(await packGround(13, file, cover))
	const n = 65536
	const step = raw.readFloatLE(0)
	const out = new Int32Array(n)
	assert.equal(step, heightStep(13))
	for (let i = 0; i < n; i++) {
		const x = i % 256
		const v = (raw[4 + i] << 8) | raw[4 + n + i]
		const d = (v >> 1) ^ -(v & 1)
		out[i] = d + (i < 256 ? (x ? out[i - 1] : 0) : x ? out[i - 1] + out[i - 256] - out[i - 257] : out[i - 256])
		const expected = metres(x, i >> 8)
		if (cover[i] === 0 && expected < 0) assert.equal(out[i], 500 / step)
		else
			assert.ok(
				Math.abs(out[i] * step - 500 - Math.max(-500, expected)) <= step / 2 + 0.01,
				`${out[i] * step - 500} instead of ${expected}`,
			)
	}
	assert.deepEqual(raw.subarray(4 + 2 * n), Buffer.from(cover))
})
