import { Countries } from './countries.ts'
import { download } from './files.ts'

/**
 * What Minecraft servers report themselves: players and warps, from the upload service.
 * @param address of its list of players; that of warps is next to it. Without it, both stay empty.
 */
export function liveLists(address?: string) {
	let online = {
		time: 0,
		text: '{"players":[]}',
		packed: undefined as Promise<Buffer> | undefined,
		skins: new Set<string>(),
	}
	let asking: Promise<void> | undefined
	let countries: Countries | undefined

	/** The players online now. However many visitors ask, the upload service is asked at most once per second. */
	async function players() {
		if (address && Date.now() - online.time > 1000) {
			asking ??= download(address)
				.then((data) => {
					const list: { skin: string; lon: number; lat: number }[] = JSON.parse(
						Buffer.from(data).toString(),
					).players
					if (list.length) countries ??= new Countries()
					const text = JSON.stringify({
						players: list.map((p) => ({ ...p, country: countries!.at(p.lon, p.lat) })),
					})
					online = { time: Date.now(), text, packed: undefined, skins: new Set(list.map((p) => p.skin)) }
				})
				.finally(() => (asking = undefined))
			await asking
		}
		return online
	}

	let places = { time: 0, text: '{"warps":[]}', packed: undefined as Promise<Buffer> | undefined }
	let askingWarps: Promise<void> | undefined

	/** The warps of all servers. They seldom change, so the last known ones are fine while the upload service is away. */
	async function warps() {
		if (address && Date.now() - places.time > 60_000) {
			askingWarps ??= download(new URL('warps', address).href)
				.then((data) => {
					const text = Buffer.from(data).toString()
					if (!Array.isArray(JSON.parse(text).warps)) throw new Error('This is not a list of warps')
					places = { time: Date.now(), text, packed: undefined }
				})
				.catch((error) => {
					if (!places.time) throw error
					console.error(error)
					places.time = Date.now() - 50_000 // again in 10 seconds
				})
				.finally(() => (askingWarps = undefined))
			await askingWarps
		}
		return places
	}

	return { players, warps }
}
