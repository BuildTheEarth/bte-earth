export type Box = [west: number, south: number, east: number, north: number]

const row = (lat: number, z: number) => {
	const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180
	return Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * 2 ** z)
}

/** Map tiles that a box touches. */
export function squaresOf([west, south, east, north]: Box, z: number): [number, number][] {
	const n = 2 ** z
	const column = (lon: number) => Math.max(0, Math.min(n - 1, Math.floor(((lon + 180) / 360) * n)))
	const out: [number, number][] = []
	for (let y = row(north, z); y <= row(south, z); y++)
		for (let x = column(west); x <= column(east); x++) out.push([x, y])
	return out
}

export function boxOfSquare(z: number, x: number, y: number): Box {
	const lon = (x: number) => (x / 2 ** z) * 360 - 180
	const lat = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI
	return [lon(x), lat(y + 1), lon(x + 1), lat(y)]
}
