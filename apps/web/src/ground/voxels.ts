// Builds the ground between the builds out of blocks, in the same form as the converted worlds.
import { frameOf } from '../world/frame'
import { QUAD_BYTES, RECT_BYTES, SIDES, type Mesh } from '../world/mesh'

export interface Look {
	readonly texture: number
	readonly tint: number
	readonly id: number
}
const looks: Look[] = []
export function makeLook(texture: number, tint: number): Look {
	const look = { texture, tint, id: looks.length }
	looks.push(look)
	return look
}

/** What one column of the ground looks like. There is only one of these, which is filled in for each column: thousands of objects per square would take longer than all the rest. */
export interface Column {
	/** Height of the surface in metres. */
	height: number
	top: Look
	/** For the block at the top, and for the ones below it. */
	side: Look
	below: Look
	light: number
	water: boolean
	/** Leaves instead of a single tree. */
	tree?: Look
	trunk: Look
	/** A tuft of grass, drawn as two crossed pictures. */
	plant?: Look
}

export const CELLS = 128
const PAD = 3
const N = CELLS + 2 * PAD
/** Minecraft's brightness for each side, in the order axis * 2 + positive. */
const SHADE = [0.6, 0.6, 0.5, 1, 0.8, 0.8]
/** Trees stand in squares of this many blocks. */
const SPACING = 6
/** Next to builds, the ground reaches this many blocks further down, because they can be lower. */
const DEEP = 64

export const noise = (x: number, y: number) => {
	let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263)
	h = Math.imul(h ^ (h >>> 13), 1274126177)
	return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}
/** Noise that changes gradually, over about one unit. */
export const smooth = (x: number, y: number) => {
	const ix = Math.floor(x)
	const iy = Math.floor(y)
	const u = x - ix
	const v = y - iy
	const a = u * u * (3 - 2 * u)
	const b = v * v * (3 - 2 * v)
	return (
		(noise(ix, iy) * (1 - a) + noise(ix + 1, iy) * a) * (1 - b) +
		(noise(ix, iy + 1) * (1 - a) + noise(ix + 1, iy + 1) * a) * b
	)
}

/** Height of one step at a level of detail, in blocks. */
export const unitOf = (level: number) => Math.max(1, 2 ** level / 8)

export interface GroundTile {
	/** Nothing if builds cover the whole square. */
	mesh: Mesh | null
	/** Lowest and highest point in blocks. */
	lo: number
	hi: number
	/** All water of one height: more detail would show the same. */
	flat: boolean
}

// what is known about each column; a tile is finished before the next one starts
const TOPS = new Int32Array(N * N)
const KEYS = new Int32Array(N * N)
const TOP = new Uint16Array(N * N)
const SIDE = new Uint16Array(N * N)
const BELOW = new Uint16Array(N * N)
const TREE = new Int32Array(N * N)
const PLANT = new Int32Array(N * N)
const TRUNK = new Uint16Array(N * N)
const LIGHT = new Float32Array(N * N)
const WET = new Uint8Array(N * N)
const THERE = new Uint8Array(N * N)

/**
 * @param x0, z0 block position of the corner
 * @param column finds out what is at a block position; false where builds are
 */
export function buildGround(
	x0: number,
	z0: number,
	level: number,
	column: (x: number, z: number, out: Column) => boolean,
): GroundTile | null {
	const cell = 2 ** level
	const unit = unitOf(level)
	const tops = TOPS
	const k = {} as Column
	const wide = 6 * cell
	let lo = Infinity
	let hi = -Infinity
	let land = false
	let cut = false
	for (let r = 0; r < N; r++)
		for (let c = 0; c < N; c++) {
			const i = r * N + c
			THERE[i] = 0
			if (!column(x0 + (c - PAD + 0.5) * cell, z0 + (r - PAD + 0.5) * cell, k)) {
				cut = true
				continue
			}
			// far away, a forest is a carpet of leaves with holes in it
			const canopy =
				level > 1 && k.tree ? 5 + Math.round(smooth((x0 + c * cell) / wide, (z0 + r * cell) / wide) * 3) : 0
			tops[i] = Math.round((k.height + canopy) / unit)
			if (canopy) k.top = k.side = k.below = k.tree!
			THERE[i] = 1
			TOP[i] = k.top.id
			SIDE[i] = k.side.id
			BELOW[i] = k.below.id
			TREE[i] = k.tree ? k.tree.id : -1
			PLANT[i] = k.plant ? k.plant.id : -1
			TRUNK[i] = k.trunk.id
			LIGHT[i] = k.light
			WET[i] = +k.water
			KEYS[i] = k.top.id * 64 + Math.round(k.light * 32) // the same for columns that look the same
			if (r >= PAD - 1 && c >= PAD - 1 && r <= N - PAD && c <= N - PAD) {
				lo = Math.min(lo, tops[i])
				hi = Math.max(hi, tops[i])
				land ||= !k.water
			}
		}
	if (lo === Infinity) return { mesh: null, lo: 0, hi: 0, flat: true }
	// hides the gaps to neighbours of another level of detail
	const skirt = Math.ceil(Math.max(4, cell * 1.5) / unit)
	const deep = cut ? skirt + Math.ceil(DEEP / unit) : skirt
	const base = lo - deep - 1
	const flat = !land && lo === hi
	const frame = frameOf(x0, base * unit, z0, CELLS, cell, unit)
	if (!frame) return null

	const sides = Array.from({ length: 6 }, () => ({ n: 0, data: new Uint8Array(1024 * RECT_BYTES) }))
	let highest = hi - base
	/** @param plane, b in units from the base; b may be any number of steps high */
	const add = (
		side: number,
		plane: number,
		a: number,
		b: number,
		w: number,
		h: number,
		look: Look,
		light: number,
	) => {
		for (; h > 0; b += 256, h -= 256) {
			const s = sides[side]
			if ((s.n + 1) * RECT_BYTES > s.data.length) {
				const more = new Uint8Array(s.data.length * 2)
				more.set(s.data)
				s.data = more
			}
			const d = s.data
			const at = s.n++ * RECT_BYTES
			const p = Math.round(plane * 16)
			const f = light * (level < 2 ? SHADE[side] : (SHADE[side] + 1) / 2) // strong stripes would flicker in the distance
			d[at] = p
			d[at + 1] = p >> 8
			d[at + 2] = b
			d[at + 3] = b >> 8
			d[at + 4] = a
			d[at + 5] = w - 1
			d[at + 6] = Math.min(h, 256) - 1
			d[at + 7] = side | (side >> 1 === 1 ? 0 : 4 << 3) // pictures on the sides stand upright
			d[at + 8] = Math.min(255, ((look.tint >> 16) & 255) * f)
			d[at + 9] = Math.min(255, ((look.tint >> 8) & 255) * f)
			d[at + 10] = Math.min(255, (look.tint & 255) * f)
			d[at + 12] = look.texture
			d[at + 13] = look.texture >> 8
		}
	}

	// the surface: neighbours that look the same become one rectangle
	const same = (i: number, j: number) => THERE[j] === 1 && tops[i] === tops[j] && KEYS[i] === KEYS[j]
	const done = new Uint8Array(N * N)
	for (let r = 0; r < CELLS; r++)
		for (let c = 0; c < CELLS;) {
			const i = (r + PAD) * N + c + PAD
			if (!THERE[i] || done[i]) {
				c++
				continue
			}
			let w = 1
			let h = 1
			while (c + w < CELLS && !done[i + w] && same(i, i + w)) w++
			grow: for (; r + h < CELLS; h++)
				for (let x = 0; x < w; x++) if (done[i + h * N + x] || !same(i, i + h * N + x)) break grow
			for (let y = 0; y < h; y++) done.fill(1, i + y * N, i + y * N + w)
			// water lies a little below the shore, as in Minecraft
			add(3, tops[i] - base - (WET[i] && level < 3 ? 0.125 : 0), c, r, w, h, looks[TOP[i]], LIGHT[i])
			c += w
		}

	// the steps between columns
	for (const [side, dc, dr] of [
		[0, -1, 0],
		[1, 1, 0],
		[4, 0, -1],
		[5, 0, 1],
	]) {
		const alongZ = side < 2
		const next = dr * N + dc
		for (let plane = 0; plane < CELLS; plane++) {
			let start = 0
			let low = 0
			let high = 0
			let last = -1
			for (let a = 0; a <= CELLS; a++) {
				let bottom = 0
				let top = 0
				let i = -1
				if (a < CELLS) {
					i = alongZ ? (a + PAD) * N + plane + PAD : (plane + PAD) * N + a + PAD
					if (THERE[i]) {
						top = tops[i]
						bottom = THERE[i + next] ? tops[i + next] : top - deep
						if (plane === (dc + dr < 0 ? 0 : CELLS - 1)) bottom = Math.min(bottom, top) - skirt
						if (bottom >= top) i = -1
					} else i = -1
				}
				if (
					last >= 0 &&
					(i < 0 ||
						low !== bottom ||
						high !== top ||
						SIDE[last] !== SIDE[i] ||
						BELOW[last] !== BELOW[i] ||
						LIGHT[last] !== LIGHT[i])
				) {
					const at = plane + (dc + dr > 0 ? 1 : 0)
					const from = Math.max(low - base, 0)
					const to = high - base
					const crust = SIDE[last] === BELOW[last] ? 0 : 1
					add(side, at, start, from, a - start, to - from - crust, looks[BELOW[last]], LIGHT[last])
					if (crust) add(side, at, start, to - 1, a - start, 1, looks[SIDE[last]], LIGHT[last])
					last = -1
				}
				if (i >= 0 && last < 0) {
					last = i
					start = a
					low = bottom
					high = top
				}
			}
		}
	}

	if (level < 2) {
		/** A box of whole cells; what lies outside the tile belongs to the neighbour. */
		const box = (
			x: number,
			z: number,
			w: number,
			d: number,
			y: number,
			h: number,
			look: Look,
			light: number,
			closed: boolean,
		) => {
			const x1 = Math.max(0, x)
			const z1 = Math.max(0, z)
			const x2 = Math.min(CELLS, x + w)
			const z2 = Math.min(CELLS, z + d)
			if (x1 >= x2 || z1 >= z2) return
			if (x >= 0) add(0, x, z1, y, z2 - z1, h, look, light)
			if (x + w <= CELLS) add(1, x + w, z1, y, z2 - z1, h, look, light)
			if (z >= 0) add(4, z, x1, y, x2 - x1, h, look, light)
			if (z + d <= CELLS) add(5, z + d, x1, y, x2 - x1, h, look, light)
			if (closed) {
				add(3, y + h, x1, z1, x2 - x1, z2 - z1, look, light)
				add(2, y, x1, z1, x2 - x1, z2 - z1, look, light)
			}
			highest = Math.max(highest, y + h)
		}
		const from = (v: number) => Math.floor((v - 3) / SPACING)
		const to = (v: number) => Math.floor((v + CELLS * cell + 3) / SPACING)
		for (let gz = from(z0); gz <= to(z0); gz++)
			for (let gx = from(x0); gx <= to(x0); gx++) {
				const n = noise(gx, gz)
				const bx = gx * SPACING + 1 + Math.floor(n * 4)
				const bz = gz * SPACING + 1 + Math.floor((n * 64) % 4)
				const cx = Math.floor((bx - x0) / cell)
				const cz = Math.floor((bz - z0) / cell)
				if (cx < -PAD || cz < -PAD || cx >= CELLS + PAD || cz >= CELLS + PAD) continue
				const i = (cz + PAD) * N + cx + PAD
				if (!THERE[i] || TREE[i] < 0) continue
				const leaves = looks[TREE[i]]
				const height = 5 + Math.floor(((n * 977) % 1) * 4)
				const foot = tops[i] - base
				const light = 0.88 + Math.floor(n * 5) * 0.04
				if (level === 0) {
					box(cx, cz, 1, 1, foot, height - 3, looks[TRUNK[i]], 1, false)
					box(cx - 2, cz - 2, 5, 5, foot + height - 3, 2, leaves, light, true)
					box(cx - 1, cz - 1, 3, 3, foot + height - 1, 2, leaves, light, true)
				} else {
					const wide = (n * 31) % 1 < 0.5 ? 2 : 3
					box(cx - 1, cz - 1, wide, wide, foot + height - 3, 2, leaves, light, true)
					box(
						cx - (wide === 2 ? 1 : 0),
						cz - (wide === 2 ? 1 : 0),
						wide - 1,
						wide - 1,
						foot + height - 1,
						2,
						leaves,
						light,
						true,
					)
				}
			}
	}

	const plants: [number, number, number, Look][] = []
	if (level === 0)
		for (let r = 0; r < CELLS; r++)
			for (let c = 0; c < CELLS; c++) {
				const i = (r + PAD) * N + c + PAD
				if (THERE[i] && PLANT[i] >= 0) plants.push([c, tops[i] - base, r, looks[PLANT[i]]])
			}
	const quads = new ArrayBuffer(plants.length * 4 * QUAD_BYTES)
	const corners = new Uint16Array(quads)
	const rest = new Uint8Array(quads)
	plants.forEach(([x, y, z, look], p) => {
		// two diagonals, each seen from both sides
		;[
			[0.15, 0.15, 0.85, 0.85],
			[0.85, 0.85, 0.15, 0.15],
			[0.15, 0.85, 0.85, 0.15],
			[0.85, 0.15, 0.15, 0.85],
		].forEach(([xa, za, xb, zb], q) => {
			const at = (p * 4 + q) * QUAD_BYTES
			;[
				[xa, 0, za],
				[xb, 0, zb],
				[xb, 1, zb],
				[xa, 1, za],
			].forEach(([dx, dy, dz], v) => {
				corners[at / 2 + v * 3] = (x + dx + 1) * 256
				corners[at / 2 + v * 3 + 1] = (y + dy) * 32
				corners[at / 2 + v * 3 + 2] = (z + dz + 1) * 256
				rest[at + 24 + v * 2] = v === 1 || v === 2 ? 128 : 0
				rest[at + 25 + v * 2] = v > 1 ? 0 : 128
			})
			rest.set([look.tint >> 16, look.tint >> 8, look.tint], at + 32)
			rest.set([look.texture, look.texture >> 8], at + 36)
		})
	})
	const rectCounts = [...SIDES.map((side) => sides[side].n), ...new Array(12).fill(0)]
	const rects = new Uint8Array(rectCounts.reduce((a, b) => a + b) * RECT_BYTES)
	let at = 0
	for (const side of SIDES) {
		rects.set(sides[side].data.subarray(0, sides[side].n * RECT_BYTES), at)
		at += sides[side].n * RECT_BYTES
	}
	if (!at) return { mesh: null, lo: 0, hi: 0, flat: true }
	return {
		mesh: {
			origin: frame.slice(0, 3),
			axes: frame.slice(3),
			cell,
			unit,
			lo: 0,
			hi: highest,
			rectCounts,
			quadCounts: [0, plants.length * 4, 0],
			rects: rects.buffer,
			quads,
		},
		lo: base * unit,
		hi: (base + highest) * unit,
		flat,
	}
}
