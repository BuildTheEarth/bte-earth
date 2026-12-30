import fsp from 'node:fs/promises'
import path from 'node:path'
import { download, type FileCache } from './files.ts'
import { HEAD_BYTES, headNames, headOf, limiter } from './heads.ts'
import { pack } from './http.ts'

/** Skins of players and the pictures of heads that are part of builds, from Minecraft's server. */
export function headPictures(files: FileCache, folders: { tiles: string; cache: string }) {
	async function downloadSkin(hash: string): Promise<Uint8Array> {
		const data = await download(`https://textures.minecraft.net/texture/${hash}`)
		if (data.length > 200_000 || Buffer.from(data.subarray(1, 4)).toString() !== 'PNG')
			throw new Error(`Skin ${hash} is not a small PNG`)
		return data
	}

	const downloads = limiter(16)
	const usualHead = () =>
		fsp.readFile(path.join(folders.tiles, 'heads/player.bin')).catch(() => Buffer.alloc(HEAD_BYTES))
	/** The heads in a converted tile, one picture after the other. The game's usual player stands in for pictures that cannot be had. */
	async function heads(tile: string): Promise<{ data: Buffer; complete: boolean } | undefined> {
		const file = await fsp
			.readFile(path.join(folders.tiles, 'tiles', tile.slice(0, 3), `${tile}.tile`))
			.catch(() => undefined)
		const names = file && headNames(file)
		if (!names?.length) return undefined
		let failed = 0
		const pictures = await Promise.all(
			names.map(async (name) => {
				try {
					// the converter has those from the game, and gives them shorter names
					const picture =
						name.length === 20
							? await fsp.readFile(path.join(folders.tiles, 'heads', `${name}.bin`))
							: await fsp.readFile(
									path.join(
										folders.cache,
										await files.get(`heads-1/${name.slice(0, 2)}/${name}.bin`, 1e6, () =>
											downloads(async () => {
												try {
													return headOf(await downloadSkin(name))
												} catch (error) {
													if (/: 404$/.test(String(error))) return usualHead() // does not exist any more
													throw error
												}
											}),
										),
									),
								)
					if (picture.length === HEAD_BYTES) return picture
				} catch (error) {
					if (!failed) console.error(`Heads of tile ${tile}:`, error)
				}
				failed++
				return usualHead()
			}),
		)
		return { data: await pack(Buffer.concat(pictures)), complete: !failed }
	}

	return { heads, downloadSkin }
}
