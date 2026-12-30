import type { Style } from '../globe/generated'
import type { PackedMesh } from '../world/chunks'
import type { GroundTile } from './voxels'

// What the page asks the background threads to do, and what they answer.

export interface Setup {
	textures: string
	names: string
	columns: number
	overview: string
	/** The file of each group, and its picture from above unless the map was made by an older version. */
	groups: { uri: string; far?: string }[]
}
export type Job =
	| { kind: 'setup'; setup: Setup }
	/** Picture or heights for a map tile of the globe. */
	| { kind: 'image'; x: number; y: number; z: number; style: Style }
	| { kind: 'heights'; x: number; y: number; z: number; samples: number }
	/** Height of the ground at one place. */
	| { kind: 'height'; lon: number; lat: number }
	/** Whether a build team has sent chunks of one place. */
	| { kind: 'chunks'; lon: number; lat: number }
	/** Blocks of a square of ground; x and z are block positions. Plain ground has the shape of the land, but does not look like Minecraft. */
	| { kind: 'ground'; x: number; z: number; level: number; style: Style }
	/** Roads for a map tile of the globe. */
	| { kind: 'roadImage'; x: number; y: number; z: number; size: number }
	/** Roads for a square of blocks; see roadSquare. */
	| { kind: 'roads'; x: number; z: number; level: number; size: number; tops?: ArrayBuffer; unit: number }
	/** What identifies the shape of a cell, by its picture from above. */
	| { kind: 'outline'; uri: string }
	/** A converted tile. */
	| { kind: 'tile'; url: string }
	/** The pictures of a tile's heads. */
	| { kind: 'heads'; url: string }
export interface Results {
	setup: null
	image: ImageBitmap
	heights: Float32Array
	height: number
	chunks: boolean
	ground: (Omit<GroundTile, 'mesh'> & { mesh?: PackedMesh }) | null
	outline: string | null
	roadImage: ImageBitmap
	roads: ImageBitmap | null
	tile: PackedMesh
	heads: ArrayBuffer
}
export type Reply = { id: number; result?: Results[Job['kind']]; error?: string }
