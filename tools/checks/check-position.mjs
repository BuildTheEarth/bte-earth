// Takes the finished full-detail tiles back to block coordinates with an independent projection library
// and checks that every tile edge lands on the 128-block grid, inside the cell that lists the tile.
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import zlib from 'node:zlib'
import { readTile, RECT_BYTES } from '../../apps/frontend/src/world/mesh.ts'
import bte from 'bte-projection'
const { BTE_PROJECTION } = bte

const dir = process.argv[2] ?? fileURLToPath(new URL('../../data/tiles/', import.meta.url))
const A = 6378137
const E2 = 0.00669437999014

function toBlock([x, y, z]) {
	const p = Math.hypot(x, y)
	let lat = Math.atan2(z, p * (1 - E2))
	let n = 0
	for (let i = 0; i < 8; i++) {
		n = A / Math.sqrt(1 - E2 * Math.sin(lat) ** 2)
		lat = Math.atan2(z + E2 * n * Math.sin(lat), p)
	}
	const block = BTE_PROJECTION.fromGeo({ lat: (lat * 180) / Math.PI, lon: (Math.atan2(y, x) * 180) / Math.PI })
	return [block.x, p / Math.cos(lat) - n, block.y]
}

let tiles = 0
let worst = 0
let worstHeight = 0
let inside = 0
const world = JSON.parse(fs.readFileSync(`${dir}/manifest.json`))
for (const cell of world.groups.flatMap((g) => JSON.parse(fs.readFileSync(`${dir}/${g.uri}`)).cells)) {
	const [cx, cz] = cell.id.split('_').map(Number)
	const full = JSON.parse(fs.readFileSync(`${dir}/${cell.uri}`)).at(-1)
	for (let k = 2; k < full.length; k += 5) {
		const m = readTile(
			new Uint8Array(zlib.gunzipSync(fs.readFileSync(`${dir}/tiles/${full[k].slice(0, 3)}/${full[k]}.tile`)))
				.buffer,
		)
		const view = new DataView(m.rects)
		// the outermost edges of all solid faces, in cells
		const low = [Infinity, Infinity, Infinity]
		const high = low.map((v) => -v)
		const count = m.rectCounts.slice(0, 6).reduce((a, b) => a + b)
		for (let i = 0; i < count; i++) {
			const at = i * RECT_BYTES
			const plane = view.getUint16(at, true) / 16
			const b = view.getUint16(at + 2, true)
			const a = view.getUint8(at + 4)
			const w = view.getUint8(at + 5) + 1
			const h = view.getUint8(at + 6) + 1
			const axis = (view.getUint8(at + 7) & 7) >> 1
			const [from, to] =
				axis === 0
					? [
							[plane, b, a],
							[plane, b + h, a + w],
						]
					: axis === 1
						? [
								[a, plane, b],
								[a + w, plane, b + h],
							]
						: [
								[a, b, plane],
								[a + w, b + h, plane],
							]
			for (let c = 0; c < 3; c++) {
				low[c] = Math.min(low[c], from[c])
				high[c] = Math.max(high[c], to[c])
			}
		}
		const place = ([x, y, z]) =>
			toBlock(
				[0, 1, 2].map(
					(i) => m.origin[i] + m.axes[i] * x + m.axes[3 + i] * y + m.axes[6 + i] * z + m.axes[9 + i] * x * z,
				),
			)
		const lo = place(low)
		const hi = place(high)
		const off = (v) => Math.abs(v - Math.round(v / 128) * 128)
		worst = Math.max(worst, off(lo[0]), off(lo[2]), off(hi[0]), off(hi[2]))
		worstHeight = Math.max(worstHeight, Math.abs(lo[1] * 16 - Math.round(lo[1] * 16)) / 16)
		if (Math.floor((lo[0] + hi[0]) / 2 / 4096) === cx && Math.floor((lo[2] + hi[2]) / 2 / 4096) === cz) inside++
		tiles++
	}
}
console.log(
	`${tiles} full-detail tiles, ${inside} in the right cell; worst edge error ${worst.toFixed(3)} blocks, height ${worstHeight.toFixed(4)} blocks`,
)
if (inside !== tiles || worst > 0.05) process.exit(1)
