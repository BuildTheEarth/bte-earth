// Reads every tile the way the map does, and checks that all faces lie inside it and that the cells list exactly the tiles that exist.
// Usage: node check-tiles.mjs [TILES_DIR]
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import zlib from 'node:zlib'
import { QUAD_BYTES, readTile, RECT_BYTES, SIDES } from '../../apps/frontend/src/world/mesh.ts'

const dir = process.argv[2] ?? fileURLToPath(new URL('../../data/tiles/', import.meta.url))
const SIZE = 128
const listed = new Set()
for (const g of JSON.parse(fs.readFileSync(`${dir}/manifest.json`)).groups)
	for (const c of JSON.parse(fs.readFileSync(`${dir}/${g.uri}`)).cells) {
		const levels = JSON.parse(fs.readFileSync(`${dir}/${c.uri}`))
		if (levels.length !== 6 || levels[0][2] !== c.top)
			throw new Error(`${c.id}: the list does not start with the tile that the group names`)
		levels.forEach((list, i) => {
			for (let k = 0; k < list.length; k += 5) {
				if (list[k] >= 2 ** i || list[k + 1] >= 2 ** i || list[k + 3] > list[k + 4])
					throw new Error(`${c.id}: impossible tile ${list.slice(k, k + 5)}`)
				listed.add(list[k + 2])
			}
		})
	}
let tiles = 0
let faces = 0
let heads = 0
for (const name of listed) {
	const data = zlib.gunzipSync(fs.readFileSync(`${dir}/tiles/${name.slice(0, 3)}/${name}.tile`))
	const m = readTile(new Uint8Array(data).buffer)
	const view = new DataView(m.rects)
	const bad = (text) => {
		throw new Error(`${name}: ${text}`)
	}
	let row = 0
	m.rectCounts.forEach((count, group) => {
		const side = SIDES[group % 6]
		const axis = side >> 1
		for (let i = 0; i < count; i++, row++) {
			const at = row * RECT_BYTES
			const plane = view.getUint16(at, true) / 16
			const b = view.getUint16(at + 2, true)
			const a = view.getUint8(at + 4)
			const w = view.getUint8(at + 5) + 1
			const h = view.getUint8(at + 6) + 1
			if ((view.getUint8(at + 7) & 7) !== side) bad('a face is in the wrong group')
			if (a + w > SIZE) bad('a face is too wide')
			const [lo, hi] = axis === 1 ? [plane, plane] : [b, b + h]
			if (lo < m.lo - 0.001 || hi > m.hi + 0.001 || (axis === 1 ? b + h : plane) > SIZE)
				bad('a face lies outside')
		}
	})
	if (
		row * RECT_BYTES !== m.rects.byteLength ||
		m.quads.byteLength !== m.quadCounts.reduce((a, b) => a + b) * QUAD_BYTES
	)
		bad('wrong number of faces')
	if (m.heads) {
		const at = new Uint16Array(m.heads)
		for (let q = 0; q < at.length; q += QUAD_BYTES / 2) {
			if (at[q + 18] >= m.pictures) bad('a head has no picture')
			for (let c = 0; c < 12; c++) {
				const p = c % 3 === 1 ? at[q + c] / 32 : at[q + c] / 256 - 1
				if (c % 3 === 1 ? p < m.lo - 0.001 || p > m.hi + 0.001 : p < 0 || p > SIZE) bad('a head lies outside')
			}
		}
		heads += m.heads.byteLength / QUAD_BYTES / 12
	}
	faces += row + m.quads.byteLength / QUAD_BYTES
	tiles++
}
console.log(`${tiles} tiles valid, ${faces} faces, ${heads} heads`)
