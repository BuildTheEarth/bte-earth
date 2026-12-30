import '../node-buffer'
import { BTE_PROJECTION } from 'bte-projection'

const A = 6378137
const E2 = 0.0066943799901413165

/** Earth-centred position of a block position. Throws outside the projection. */
export function toEcef(x: number, y: number, z: number): number[] {
	const { lon, lat } = BTE_PROJECTION.toGeo({ x, y: z })
	const a = (lat * Math.PI) / 180
	const o = (lon * Math.PI) / 180
	const n = A / Math.sqrt(1 - E2 * Math.sin(a) ** 2)
	const at = [
		(n + y) * Math.cos(a) * Math.cos(o),
		(n + y) * Math.cos(a) * Math.sin(o),
		(n * (1 - E2) + y) * Math.sin(a),
	]
	if (!at.every(Number.isFinite)) throw new Error('Outside the projection')
	return at
}

/**
 * Where a square lies on Earth: position of its corner, then what one cell to the east, one unit up and one cell to the south adds,
 * and what is added for x * z. The same as TileWriter.Frame, except that a square that the projection cuts has none.
 */
export function frameOf(
	x: number,
	y: number,
	z: number,
	cells: number,
	cell: number,
	unit: number,
): number[] | undefined {
	try {
		const s = cells * cell
		const o = toEcef(x, y, z)
		const e = toEcef(x + s, y, z)
		const n = toEcef(x, y, z + s)
		const far = toEcef(x + s, y, z + s)
		const up = toEcef(x, y + 16, z)
		for (const c of [e, n, far]) if (Math.hypot(c[0] - o[0], c[1] - o[1], c[2] - o[2]) > s * 3) return undefined
		const part = (f: (i: number) => number) => [0, 1, 2].map(f)
		return [
			...o,
			...part((i) => (e[i] - o[i]) / cells),
			...part((i) => ((up[i] - o[i]) / 16) * unit),
			...part((i) => (n[i] - o[i]) / cells),
			...part((i) => (far[i] - e[i] - n[i] + o[i]) / cells ** 2),
		]
	} catch {
		return undefined
	}
}

/** Turns earth-centred positions into cells and units from the corner of a frame, apart from the tiny part for x * z. */
export function inverse(f: ArrayLike<number>): (x: number, y: number, z: number) => [number, number, number] {
	const [a, b, c, d, e, g, h, i, j] = Array.from({ length: 9 }, (_, k) => f[k + 3])
	const det = a * (e * j - g * i) - d * (b * j - c * i) + h * (b * g - c * e)
	const m = [
		e * j - g * i,
		g * h - d * j,
		d * i - e * h,
		c * i - b * j,
		a * j - c * h,
		b * h - a * i,
		b * g - c * e,
		c * d - a * g,
		a * e - b * d,
	].map((v) => v / det)
	return (px, py, pz) => {
		const x = px - f[0]
		const y = py - f[1]
		const z = pz - f[2]
		return [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z]
	}
}
