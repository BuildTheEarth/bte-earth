// Makes the picture of the whole planet used for zoomed-out views. Run once: node src/build-overview.ts [DATA_FOLDER]
import fs from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { FILE_DEGREES, LandCover, OVERVIEW_HEIGHT, OVERVIEW_WIDTH } from './landcover.ts'

const cover = new LandCover(path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '../../../data/cache')))
const names = [...(await cover.list())]
const size = OVERVIEW_WIDTH / (360 / FILE_DEGREES)
const out = new Uint8Array(OVERVIEW_WIDTH * OVERVIEW_HEIGHT)
let next = 0
let done = 0

async function work() {
	while (next < names.length) {
		const name = names[next++]
		for (let attempt = 1; ; attempt++)
			try {
				const p = await cover.read(name, 0, 0, 1, 1, 1 / size)
				const lat = Number(name.slice(1, 3)) * (name[0] === 'S' ? -1 : 1)
				const lon = Number(name.slice(4)) * (name[3] === 'W' ? -1 : 1)
				const left = ((lon + 180) / 360) * OVERVIEW_WIDTH
				const top = ((90 - lat - FILE_DEGREES) / 180) * OVERVIEW_HEIGHT
				for (let y = 0; y < size; y++)
					for (let x = 0; x < size; x++) {
						// the most common class in this pixel's part of the file
						const counts = new Map<number, number>()
						let best = 0
						let most = 0
						for (let v = Math.floor((y * p.h) / size); v < Math.max(((y + 1) * p.h) / size, 1); v++)
							for (let u = Math.floor((x * p.w) / size); u < Math.max(((x + 1) * p.w) / size, 1); u++) {
								const c = p.data[v * p.width + u]
								const n = (counts.get(c) ?? 0) + 1
								counts.set(c, n)
								if (n > most) [best, most] = [c, n]
							}
						out[(top + y) * OVERVIEW_WIDTH + left + x] = best
					}
				break
			} catch (error) {
				if (attempt === 5) throw error
				await new Promise((r) => setTimeout(r, 1000 * attempt))
			}
		if (++done % 100 === 0) console.log(`${done} of ${names.length}`)
	}
}
await Promise.all(Array.from({ length: 24 }, work))
fs.writeFileSync(cover.overviewFile, gzipSync(out))
console.log(`${cover.overviewFile}: ${(fs.statSync(cover.overviewFile).size / 1e6).toFixed(1)} MB`)
