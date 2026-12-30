// Makes the ground between the builds out of Minecraft blocks, and unpacks the builds. Runs outside the page's main thread.
import '../node-buffer'
import { BTE_PROJECTION } from 'bte-projection'
import type { Colour } from './far'
import type { Style } from '../globe/generated'
import { roadImage, roadSquare } from './roadpaint'
import { pack, parts } from '../world/chunks'
import { levelQuads, readTile } from '../world/mesh'
import { buildGround, CELLS, noise, smooth, type GroundTile } from './voxels'
import { blockGrid, buildsIn, CELL, GROUP, groups, hasChunks, outline, readGroup, setBuilds, square } from './builds'
import type { Job, Reply, Results, Setup } from './jobs'
import { choose, gap, heatAt, known, paletteAt, readTextures, shades, surface, textures, TREES, WATER } from './palette'
import { DEEPEST, get, land, latOf, lonOf, mercator, sample, SIZE, source } from './sources'

/** Near the camera, the globe is lowered so that it never shows through the blocks that are drawn on top of it. */
const SINK = 40
const SINK_LEVEL = 12
const SMOOTH_LEVEL = 13

let texturesUri = ''
/** Done when everything is known that drawing needs. */
let prepared: Promise<void> = new Promise(() => {})
async function setup(s: Setup) {
	const [show] = await Promise.all([setBuilds(s), texturesUri === s.textures || readTextures(s)])
	texturesUri = s.textures
	show()
}

async function heights(z: number, x: number, y: number, samples: number): Promise<Float32Array> {
	const s = source(z, x, y)
	const { heights: h, cover } = await land(s.key)
	const out = new Float32Array(samples * samples)
	for (let r = 0; r < samples; r++)
		for (let c = 0; c < samples; c++) {
			const fx = c / (samples - 1)
			const fy = r / (samples - 1)
			const px = s.left + fx * s.scale * SIZE
			const py = s.top + fy * s.scale * SIZE
			out[r * samples + c] = surface(
				sample(h, px, py),
				cover[Math.min(255, Math.floor(py)) * SIZE + Math.min(255, Math.floor(px))],
				lonOf(z, x + fx),
				latOf(z, y + fy),
			)
		}
	if (z < SINK_LEVEL) return out
	if (z < SMOOTH_LEVEL) return out.map((v) => v - SINK)
	// the lowest point around, so that no ridge between two samples sticks out of the blocks
	return out.map((_, i) => {
		let low = Infinity
		for (
			let r = Math.max(0, Math.floor(i / samples) - 1);
			r <= Math.min(samples - 1, Math.floor(i / samples) + 1);
			r++
		)
			for (let c = Math.max(0, (i % samples) - 1); c <= Math.min(samples - 1, (i % samples) + 1); c++)
				low = Math.min(low, out[r * samples + c])
		return low - SINK
	})
}

async function heightAt(lon: number, lat: number): Promise<number> {
	const z = 12
	const gx = ((lon + 180) / 360) * 2 ** z
	const gy = mercator(lat) * 2 ** z
	const x = Math.floor(gx)
	const y = Math.floor(gy)
	if (y < 0 || y >= 2 ** z) return 0 // next to the poles
	const { heights: h, cover } = await land(`${z}/${x}/${y}`)
	const px = (gx - x) * SIZE
	const py = (gy - y) * SIZE
	return surface(sample(h, px, py), cover[Math.floor(py) * SIZE + Math.floor(px)], lon, lat)
}

async function ground(x0: number, z0: number, level: number, style: Style): Promise<GroundTile | null> {
	const cell = 2 ** level
	const size = CELLS * cell
	const z = level > 3 ? DEEPEST - 1 : DEEPEST
	const scale = 2 ** z * SIZE
	const margin = 6 * cell
	// positions on the map: some are exact, the ones between are filled in
	const G = 8
	const step = (size + 2 * margin) / G
	const grid = new Float64Array((G + 1) ** 2 * 3)
	let west = Infinity
	let east = -Infinity
	let north = Infinity
	let south = -Infinity
	for (let r = 0; r <= G; r++)
		for (let c = 0; c <= G; c++) {
			const i = (r * (G + 1) + c) * 3
			const x = x0 - margin + c * step
			const y = z0 - margin + r * step
			let geo
			try {
				geo = BTE_PROJECTION.toGeo({ x, y })
				const back = BTE_PROJECTION.fromGeo(geo)
				if (Math.abs(back.x - x) + Math.abs(back.y - y) > 10) return null
			} catch {
				return null // the projection has a cut here
			}
			grid[i] = ((geo.lon + 180) / 360) * scale
			grid[i + 1] = mercator(geo.lat) * scale
			grid[i + 2] = geo.lat
			west = Math.min(west, grid[i])
			east = Math.max(east, grid[i])
			north = Math.min(north, grid[i + 1])
			south = Math.max(south, grid[i + 1])
		}
	if (!(east - west < 4 * SIZE && south - north < 4 * SIZE) || north < 8 || south > scale - 8) return null

	// the part of the map that is needed, from as many files as it takes
	const reach = 6
	const left = Math.floor(west) - reach
	const top = Math.floor(north) - reach
	const width = Math.ceil(east) + reach - left
	const height = Math.ceil(south) + reach - top
	const h = new Float32Array(width * height)
	const covers = new Uint8Array(width * height)
	const jobs: Promise<void>[] = []
	for (let ty = top >> 8; ty <= (top + height - 1) >> 8; ty++)
		for (let tx = left >> 8; tx <= (left + width - 1) >> 8; tx++)
			jobs.push(
				land(`${z}/${(tx + 2 ** z) % 2 ** z}/${ty}`).then((t) => {
					for (let y = Math.max(top, ty * SIZE); y < Math.min(top + height, (ty + 1) * SIZE); y++) {
						const a = Math.max(left, tx * SIZE)
						const b = Math.min(left + width, (tx + 1) * SIZE)
						const from = (y - ty * SIZE) * SIZE + a - tx * SIZE
						const to = (y - top) * width + a - left
						h.set(t.heights.subarray(from, from + b - a), to)
						covers.set(t.cover.subarray(from, from + b - a), to)
					}
				}),
			)
	const near = new Set<string>()
	for (let x = x0 - margin - CELL; x <= x0 + size + margin + CELL; x += CELL)
		for (let y = z0 - margin - CELL; y <= z0 + size + margin + CELL; y += CELL) near.add(square(x, y, GROUP))
	const [found] = await Promise.all([
		Promise.all([...near].filter((key) => groups.has(key)).map((key) => readGroup(groups.get(key)!))),
		...jobs,
	])
	// only the ones that touch this square, because every column looks through them
	const cells = (
		await Promise.all(found.map((g) => g.cells.around(x0 - margin, z0 - margin, size + 2 * margin, level)))
	).flat()

	// lakes and rivers are smooth, although the measured heights are not
	const calm = new Float32Array(h)
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const i = y * width + x
			if (covers[i] !== WATER) continue
			let sum = 0
			let n = 0
			for (let v = Math.max(0, y - 3); v <= Math.min(height - 1, y + 3); v++)
				for (let u = Math.max(0, x - 3); u <= Math.min(width - 1, x + 3); u++)
					if (covers[v * width + u] === WATER) {
						sum += h[v * width + u]
						n++
					}
			calm[i] = sum / n - 1
		}
	const at = (px: number, py: number) => {
		const u = px - 0.5
		const v = py - 0.5
		const c = Math.floor(u)
		const r = Math.floor(v)
		const a = u - c
		const b = v - r
		const i = r * width + c
		return (
			(calm[i] * (1 - a) + calm[i + 1] * a) * (1 - b) + (calm[i + width] * (1 - a) + calm[i + width + 1] * a) * b
		)
	}
	const metres = (40075017 / scale) * Math.cos((grid[((G / 2) * (G + 1) + G / 2) * 3 + 2] * Math.PI) / 180)
	const pixel = Math.max(1, cell / metres)
	const natural = style === 'natural'
	const grain = Math.max(1, cell / 4)
	const fine = level < 3 ? 2 : 0
	const lights = level < 3 ? 16 : 8
	const lon = (px: number) => ((px + left) / scale) * 360 - 180

	/** Land cover at a pixel. Far away, a single different spot takes the look of its surroundings. */
	const coverAt = (px: number, py: number) => {
		const at = (dx: number, dy: number) => covers[Math.floor(py + dy) * width + Math.floor(px + dx)]
		const own = at(0, 0)
		if (level < 3) return own
		const s = pixel
		const [a, b, c, d] = [at(-s, 0), at(s, 0), at(0, -s), at(0, s)]
		return (a === b && (a === c || a === d)) || (a === c && a === d) ? a : b === c && b === d ? b : own
	}

	return buildGround(x0, z0, level, (x, y, out) => {
		for (const c of cells) if (c.covers(x, y)) return false
		const fx = (x - x0 + margin) / step
		const fy = (y - z0 + margin) / step
		const c = Math.min(G - 1, Math.floor(fx))
		const r = Math.min(G - 1, Math.floor(fy))
		const a = fx - c
		const b = fy - r
		const i = (r * (G + 1) + c) * 3
		const j = i + (G + 1) * 3
		const mix = (k: number) =>
			(grid[i + k] * (1 - a) + grid[i + 3 + k] * a) * (1 - b) + (grid[j + k] * (1 - a) + grid[j + 3 + k] * a) * b
		const px = mix(0) - left
		const py = mix(1) - top
		const lat = mix(2)
		// rough up the straight 10 m edges of the land cover
		let raw = coverAt(px, py)
		if (
			fine &&
			(coverAt(px - fine / 2, py - fine / 2) !== raw ||
				coverAt(px + fine / 2, py - fine / 2) !== raw ||
				coverAt(px - fine / 2, py + fine / 2) !== raw ||
				coverAt(px + fine / 2, py + fine / 2) !== raw)
		)
			raw = coverAt(px + (smooth(x / 9, y / 9) - 0.5) * fine, py + (smooth(y / 9 + 99, x / 9) - 0.5) * fine)
		const metresUp = at(px, py)
		const e = at(px + pixel, py) - metresUp
		const s = at(px, py + pixel) - metresUp
		const reach = metres * pixel
		const cover = known(raw, metresUp, lat)
		const wet = cover === WATER
		// hills are lit from the north-west, in steps so that faces can still be merged
		const light = wet ? 1 : Math.round(Math.max(0.7, Math.min(1.12, 1 + ((e + s) / reach) * 0.5)) * lights) / lights
		out.height = surface(metresUp, cover, lon(px), lat)
		out.light = light
		if (!natural) {
			out.top = out.side = out.below = out.trunk = shades[cover]
			out.water = wet
			out.tree = out.plant = undefined // they would look built
			return true
		}
		const heat = heatAt(lat, metresUp)
		const p = paletteAt(heat)
		const slope = wet ? 0 : Math.hypot(e, s) / reach
		const block = choose(p, cover, heat, metresUp, slope, x, y, grain)
		const green = block === p.lush || block === p.dry || block === p.podzol
		out.top = block
		out.water = block === p.water
		out.side = green && level < 2 ? p.under.grass : block
		out.below = green && level < 2 ? p.under.dirt : block
		out.tree =
			cover === TREES && (level > 2 || !gap(x, y)) && slope < 1.6
				? p.leaves[Math.floor(smooth(x / 40 / grain, y / 40 / grain) * 2.99)]
				: undefined
		out.trunk = p.under.trunk
		out.plant =
			!level && green && slope < 0.8 && noise(Math.floor(x) + 7, Math.floor(y)) < 0.05 * smooth(x / 15, y / 15)
				? p.under.plant
				: undefined
		return true
	})
}

async function image(z: number, x: number, y: number, style: Style): Promise<ImageBitmap> {
	const k = source(z, x, y)
	const average = await textures!.average
	const locate = blockGrid(z, x, y)
	const at = new Float64Array(2)
	const [{ heights: elevations, cover: covers }, builds] = await Promise.all([land(k.key), buildsIn(z, locate)])
	const data = new ImageData(SIZE, SIZE)
	const out = new Uint32Array(data.data.buffer)
	const metres = (40075017 / 2 ** z / SIZE) * Math.cos((latOf(z, y + 0.5) * Math.PI) / 180)

	const built: Colour = [0, 0, 0, 0]
	for (let r = 0; r < SIZE; r++) {
		const lat = latOf(z, y + (r + 0.5) / SIZE)
		for (let c = 0; c < SIZE; c++) {
			const i = r * SIZE + c
			const inside = locate((c + 0.5) / SIZE, (r + 0.5) / SIZE, at)
			const wx = inside ? at[0] : (x * SIZE + c) * metres
			const wz = inside ? at[1] : (y * SIZE + r) * metres
			// a build that covers only a little of a pixel should not vanish, so it counts for more
			const share = inside && builds.at(wx, wz, metres, built) ? Math.sqrt(built[3]) : 0
			if (share > 0.99) {
				out[i] = 0xff000000 | (built[2] << 16) | (built[1] << 8) | built[0]
				continue
			}
			const px = k.left + (c + 0.5) * k.scale
			const py = k.top + (r + 0.5) * k.scale
			const height = sample(elevations, px, py)
			const cover = known(covers[Math.floor(py) * SIZE + Math.floor(px)], height, lat)
			const wet = cover === WATER
			const reach = metres
			const east = sample(elevations, px + 1, py) - height
			const south = sample(elevations, px, py + 1) - height
			let b = shades[cover]
			if (style === 'natural') {
				// far away, one pixel covers many blocks: use the scale of the picture for the patterns
				const s = Math.max(1, metres / 8)
				const space = metres > 150
				const bx = Math.floor(wx / s)
				const bz = Math.floor(wz / s)
				const heat = heatAt(lat, height)
				const p = paletteAt(heat)
				const slope = wet || metres > 200 ? 0 : Math.hypot(east, south) / reach
				b =
					cover === TREES && !gap(bx, bz)
						? p.leaves[space ? 0 : Math.floor(smooth(bx / 40, bz / 40) * 2.99)]
						: choose(p, cover, heat, height, slope, bx, bz, space ? Infinity : 1)
			}
			// hills are lit from the north-west, stronger from far away so that mountains stand out
			const light = wet
				? 1
				: Math.max(0.55, Math.min(1.25, 1 + ((east + south) / reach) * (metres > 200 ? 3 : 0.8)))
			const color = average[b.texture]
			const red = Math.min(255, (((color & 255) * ((b.tint >> 16) & 255)) / 255) * light)
			const green = Math.min(255, ((((color >> 8) & 255) * ((b.tint >> 8) & 255)) / 255) * light)
			const blue = Math.min(255, ((((color >> 16) & 255) * (b.tint & 255)) / 255) * light)
			out[i] =
				0xff000000 |
				((blue + (built[2] - blue) * share) << 16) |
				((green + (built[1] - green) * share) << 8) |
				(red + (built[0] - red) * share)
		}
	}
	// WebGL cannot flip this kind of image while uploading it, so it is stored bottom-up as Cesium expects
	return createImageBitmap(data, { imageOrientation: 'flipY' })
}

async function run(job: Job): Promise<[Results[Job['kind']], Transferable[]]> {
	switch (job.kind) {
		case 'setup': {
			const next = setup(job.setup)
			if (!texturesUri) prepared = next
			await next
			return [null, []]
		}
		case 'height':
			return [await heightAt(job.lon, job.lat), []]
		case 'chunks': {
			await prepared
			return [await hasChunks(job.lon, job.lat), []]
		}
		case 'image': {
			await prepared
			const picture = await image(job.z, job.x, job.y, job.style)
			return [picture, [picture]]
		}
		case 'heights': {
			const result = await heights(job.z, job.x, job.y, job.samples)
			return [result, [result.buffer]]
		}
		case 'ground': {
			await prepared
			const result = await ground(job.x, job.z, job.level, job.style)
			if (!result?.mesh) return [result && { ...result, mesh: undefined }, []]
			const mesh = pack(result.mesh)
			return [{ ...result, mesh }, parts(mesh)]
		}
		case 'outline':
			return [await outline(job.uri), []]
		case 'roadImage': {
			const picture = await roadImage(job.z, job.x, job.y, job.size)
			return [picture, [picture]]
		}
		case 'roads': {
			const picture = await roadSquare(job.x, job.z, job.level, job.size, job.tops, job.unit)
			return [picture, picture ? [picture] : []]
		}
		case 'tile': {
			const mesh = readTile(await (await get(job.url)).arrayBuffer())
			mesh.flats = levelQuads(
				mesh.quads,
				mesh.quadCounts.reduce((a, b) => a + b, 0),
			)
			const packed = pack(mesh)
			return [packed, parts(packed)]
		}
		case 'heads': {
			const pictures = await (await get(job.url)).arrayBuffer()
			return [pictures, [pictures]]
		}
	}
}

self.onmessage = async ({ data: { id, job } }: MessageEvent<{ id: number; job: Job }>) => {
	try {
		const [result, transfer] = await run(job)
		;(self as unknown as Worker).postMessage({ id, result } satisfies Reply, transfer)
	} catch (error) {
		self.postMessage({ id, error: String(error) } satisfies Reply)
	}
}
