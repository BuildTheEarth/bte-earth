import assert from 'node:assert/strict'
import test from 'node:test'
import { deflateSync, gzipSync } from 'node:zlib'
import { HEAD_BYTES, headNames, headOf, limiter } from '../src/heads.ts'

/** A picture where every pixel is made by a function that gives the bytes of a row. */
function png(
	width: number,
	height: number,
	bits: number,
	type: number,
	row: (y: number) => number[],
	extra: [string, number[]][] = [],
) {
	const chunk = (name: string, body: Uint8Array) => {
		const head = Buffer.alloc(8)
		head.writeUInt32BE(body.length)
		head.write(name, 4)
		return Buffer.concat([head, body, Buffer.alloc(4)])
	}
	const size = Buffer.alloc(13)
	size.writeUInt32BE(width)
	size.writeUInt32BE(height, 4)
	size.set([bits, type], 8)
	const rows = Buffer.concat(Array.from({ length: height }, (_, y) => Buffer.from([0, ...row(y)])))
	return Buffer.concat([
		Buffer.alloc(8),
		chunk('IHDR', size),
		...extra.map(([n, b]) => chunk(n, Uint8Array.from(b))),
		chunk('IDAT', deflateSync(rows)),
		chunk('IEND', Buffer.alloc(0)),
	])
}
const pixel = (head: Uint8Array, x: number, y: number) => [...head.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)]
const across = (n: number, f: (x: number) => number[]) => Array.from({ length: n }, (_, x) => f(x)).flat()

test('the head is cut out of a skin', () => {
	const head = headOf(png(64, 64, 8, 6, (y) => across(64, (x) => [x, y, 7, x < 40 ? 0 : 255])))
	assert.equal(head.length, HEAD_BYTES)
	assert.deepEqual(pixel(head, 9, 10), [9, 10, 7, 255]) // no holes in the head itself
	assert.deepEqual(pixel(head, 35, 10), [35, 10, 7, 0])
	assert.deepEqual(pixel(head, 41, 15), [41, 15, 7, 255])
})

test('skins with a palette, few colours or a larger size work', () => {
	const small = headOf(
		png(64, 64, 4, 3, () => across(32, (x) => [x % 2 ? 0x12 : 0x01]), [
			['PLTE', [1, 2, 3, 4, 5, 6, 7, 8, 9]],
			['tRNS', [0]],
		]),
	)
	assert.deepEqual(
		[0, 1, 2, 3].map((x) => pixel(small, x, 0)[0]),
		[1, 4, 4, 7],
	)
	assert.deepEqual(pixel(small, 32, 0), [1, 2, 3, 0])
	assert.deepEqual(pixel(headOf(png(128, 128, 8, 2, (y) => across(128, (x) => [x, y, 0]))), 5, 6), [10, 12, 0, 255])
	assert.deepEqual(pixel(headOf(png(64, 64, 1, 0, () => Array(8).fill(0x40))), 1, 0), [255, 255, 255, 255])
	assert.throws(() => headOf(png(16, 16, 8, 2, () => across(16, () => [0, 0, 0]))))
})

test('old skins without holes have nothing on the head', () => {
	const old = headOf(png(64, 32, 8, 2, () => across(64, () => [0, 0, 0])))
	assert.equal(pixel(old, 40, 8)[3], 0)
	assert.equal(pixel(old, 10, 8)[3], 255)
})

test('only names of pictures are read from a tile', () => {
	const tile = (magic: string, ...names: string[]) => {
		const count = Buffer.alloc(4)
		count.writeUInt32LE(names.length)
		return gzipSync(Buffer.concat([Buffer.from(magic), ...names.map((n) => Buffer.from(n.padEnd(64))), count]))
	}
	assert.deepEqual(headNames(tile('BTE5', 'ab'.repeat(32), '0123456789abcdef0123')), [
		'ab'.repeat(32),
		'0123456789abcdef0123',
	])
	assert.deepEqual(headNames(tile('BTE4', 'ab')), [])
	assert.throws(() => headNames(tile('BTE5', '../../secret')))
	assert.throws(() => headNames(gzipSync(Buffer.concat([Buffer.from('BTE5'), Buffer.alloc(4, 255)]))))
})

test('only so many jobs run at once, and a failed one makes room', async () => {
	const limit = limiter(2)
	let now = 0
	let most = 0
	const results = await Promise.allSettled(
		Array.from({ length: 7 }, (_, i) =>
			limit(async () => {
				most = Math.max(most, ++now)
				await new Promise((resolve) => setTimeout(resolve, 2))
				now--
				if (i === 1) throw new Error('failed')
				return i
			}),
		),
	)
	assert.equal(most, 2)
	assert.deepEqual(
		results.map((r) => (r.status === 'fulfilled' ? r.value : 'x')),
		[0, 'x', 2, 3, 4, 5, 6],
	)
})
