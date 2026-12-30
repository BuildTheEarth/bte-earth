import fsp from 'node:fs/promises'
import path from 'node:path'
import { MAX_BORDER_LEVEL, packBorders } from './borders.ts'
import { download, type FileCache } from './files.ts'
import { MAX_ROAD_LEVEL, packNames, packPlaces, packRoads, packSpots } from './roads.ts'

/** What is sent of those map tiles. The number goes up when the form changes. */
export const MAPS: Record<
	string,
	{ folder: string; deepest: number; pack: (tile: Uint8Array, z: number, x: number, y: number) => Uint8Array }
> = {
	borders: {
		folder: 'borders-1',
		deepest: MAX_BORDER_LEVEL,
		pack: (tile, z, x, y) => packBorders(z, x, y, tile),
	},
	roads: { folder: 'roads-1', deepest: MAX_ROAD_LEVEL, pack: packRoads },
	names: { folder: 'names-1', deepest: MAX_ROAD_LEVEL, pack: packNames },
	places: { folder: 'places-1', deepest: MAX_ROAD_LEVEL, pack: packPlaces },
	spots: { folder: 'spots-1', deepest: MAX_ROAD_LEVEL, pack: packSpots },
}

/** @param folder of the cache */
export function mapTileSource(files: FileCache, folder: string) {
	const mapTiles = new Map<string, Promise<Uint8Array>>()
	/** A map tile with OpenStreetMap data, from the free service of OpenFreeMap. The last few are remembered, because several files are made from one. */
	return function mapTile(z: number, x: number, y: number): Promise<Uint8Array> {
		const key = `${z}/${x}/${y}`
		let tile = mapTiles.get(key)
		if (!tile) {
			mapTiles.set(
				key,
				(tile = (async () => {
					// the address changes with every weekly version
					const source = await files.get('openfreemap.json', 24, () =>
						download('https://tiles.openfreemap.org/planet'),
					)
					const {
						tiles: [address],
					} = JSON.parse(await fsp.readFile(path.join(folder, source), 'utf8'))
					return download(address.replace('{z}', z).replace('{x}', x).replace('{y}', y))
				})()),
			)
			tile.catch(() => mapTiles.delete(key))
			if (mapTiles.size > 30) mapTiles.delete(mapTiles.keys().next().value!)
		}
		return tile
	}
}
