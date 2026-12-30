// Draws the clouds seen from space: node tools/dev/make-clouds.mjs. The picture is in the repository, so this only has to run to change it.
import fs from 'node:fs'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

const WIDE = 2048
const HIGH = 1024
const out = path.join(import.meta.dirname, '../../apps/frontend/public/clouds.png')

let seed = 20260704
const random = () => {
	seed = (seed + 0x6d2b79f5) | 0
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
	return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
}
// noise in space, so that there is no seam and nothing is squeezed at the poles
const lattice = Float32Array.from({ length: 4096 }, random)
const value = (x, y, z) => {
	let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(z, 0x1b873593)
	h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
	return lattice[(h ^ (h >>> 13)) & 4095]
}
const ease = (t) => t * t * (3 - 2 * t)
const mix = (a, b, t) => a + (b - a) * t
function noise(x, y, z) {
	const [i, j, k] = [Math.floor(x), Math.floor(y), Math.floor(z)]
	const [u, v, w] = [ease(x - i), ease(y - j), ease(z - k)]
	const line = (b, c) => mix(value(i, j + b, k + c), value(i + 1, j + b, k + c), u)
	return mix(mix(line(0, 0), line(1, 0), v), mix(line(0, 1), line(1, 1), v), w)
}
function layers(x, y, z, count) {
	let sum = 0
	let size = 0.5
	let total = 0
	for (let i = 0; i < count; i++) {
		sum += size * noise(x + i * 17.3, y - i * 9.1, z + i * 5.7)
		total += size
		size *= 0.55
		;[x, y, z] = [x * 2.03, y * 2.03, z * 2.03]
	}
	return sum / total
}
const smooth = (a, b, x) => ease(Math.min(1, Math.max(0, (x - a) / (b - a))))
const on = (lon, lat) => [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)]

/** Storms turn the clouds around them, to the left in the north and to the right in the south. */
const storms = Array.from({ length: 34 }, () => {
	const south = random() < 0.5
	const lat = (((38 + random() * 24) * Math.PI) / 180) * (south ? -1 : 1)
	return {
		at: on(random() * 2 * Math.PI, lat),
		turn: (south ? -1 : 1) * (2.2 + random() * 1.8),
		size: 0.06 + random() * 0.08,
	}
})
function turned(p) {
	for (const { at, turn, size } of storms) {
		const near = at[0] * p[0] + at[1] * p[1] + at[2] * p[2]
		const far = Math.acos(Math.min(1, near))
		if (far > size * 3) continue
		const a = turn * Math.exp(-((far / size) ** 2))
		const [c, s] = [Math.cos(a), Math.sin(a)]
		const cross = [at[1] * p[2] - at[2] * p[1], at[2] * p[0] - at[0] * p[2], at[0] * p[1] - at[1] * p[0]]
		p = p.map((v, i) => v * c + cross[i] * s + at[i] * near * (1 - c))
	}
	return p
}

const pixels = Buffer.alloc((WIDE + 1) * HIGH)
for (let r = 0; r < HIGH; r++)
	for (let q = 0; q < WIDE; q++) {
		const lat = Math.PI / 2 - ((r + 0.5) / HIGH) * Math.PI
		const degrees = (Math.abs(lat) * 180) / Math.PI
		const [x, y, z] = turned(on(((q + 0.5) / WIDE) * 2 * Math.PI, lat))
		// wind draws them out from west to east
		const bend = layers(x * 3 + 7, y * 3, z * 3, 3) - 0.5
		const wide = layers(x * 2.6 - 4, y * 2.6, z * 5, 3)
		const cloud = 0.45 * wide + 0.55 * layers(x * 6 + bend * 4, y * 6 - bend * 3, z * 12 + bend * 4, 8)
		// rain along the equator, clear deserts, weather further on, and hardly any gaps at the poles
		const about = (middle, width) => Math.exp(-(((degrees - middle) / width) ** 2))
		const wet = 0.05 * about(5, 7) - 0.05 * about(24, 9) + 0.04 * about(55, 13) + 0.12 * smooth(72, 86, degrees)
		pixels[r * (WIDE + 1) + 1 + q] = Math.round(51 * smooth(0.47, 0.7, cloud + wet)) * 5
	}
// turned to where Europe, where the map opens, has the fewest clouds
const row = (lat) => Math.floor(((90 - lat) / 180) * HIGH)
const column = (lon) => Math.floor(((lon + 180) / 360) * WIDE)
let best = [Infinity, 0]
for (let shift = 0; shift < WIDE; shift += 8) {
	let sum = 0
	for (let r = row(62); r < row(35); r++)
		for (let q = column(-12); q < column(35); q++) sum += pixels[r * (WIDE + 1) + 1 + ((q + shift) % WIDE)]
	if (sum < best[0]) best = [sum, shift]
}
for (let r = 0; r < HIGH; r++) {
	const line = pixels.subarray(r * (WIDE + 1) + 1, (r + 1) * (WIDE + 1))
	const copy = Buffer.from(line)
	for (let q = 0; q < WIDE; q++) line[q] = copy[(q + best[1]) % WIDE]
}
const chunk = (name, data) => {
	const body = Buffer.concat([Buffer.from(name), data])
	const size = Buffer.alloc(4)
	const sum = Buffer.alloc(4)
	size.writeUInt32BE(data.length)
	sum.writeUInt32BE(crc32(body))
	return Buffer.concat([size, body, sum])
}
const head = Buffer.alloc(13)
head.writeUInt32BE(WIDE, 0)
head.writeUInt32BE(HIGH, 4)
head[8] = 8 // bits, in grey
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(
	out,
	Buffer.concat([
		Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
		chunk('IHDR', head),
		chunk('IDAT', deflateSync(pixels, { level: 9 })),
		chunk('IEND', Buffer.alloc(0)),
	]),
)
const share = pixels.reduce((n, v) => n + (v > 90), 0) / pixels.length
console.log(`${out}: ${(fs.statSync(out).size / 1000).toFixed(0)} kB, ${(share * 100).toFixed(0)}% clouds`)
