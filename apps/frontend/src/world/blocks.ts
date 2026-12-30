import * as Cesium from 'cesium'
import { BoundingSphere, Cartesian2, Cartesian3, Cartesian4, Intersect, Matrix4, PrimitiveType } from 'cesium'
import type { Untyped } from '../cesium-private'
import { inverse } from './frame'
import { QUAD_WAYS, RECT_WAYS, type FaceData, type PackedMesh } from './chunks'
import type { Boxes, Culling } from './culling'
import { RECT_BYTES, SIDES } from './mesh'
import { RECTS, QUADS, fragment, HEAD_ROWS, HEAD_COLUMNS, HEAD_WIDTH, HEAD_HEIGHT } from './shaders'

// The parts of Cesium that draw things are exported but have no types.
const {
	BlendingState,
	ClearCommand,
	DrawCommand,
	Pass,
	PixelDatatype,
	PixelFormat,
	RenderState,
	Sampler,
	ShaderProgram,
	StencilConstants,
	Texture,
	TextureMagnificationFilter,
	TextureMinificationFilter,
} = Cesium as Untyped

/** Part of a tile, in cells from its corner: west, north, east, south. */
export type Clip = readonly [number, number, number, number]

/** Makes everything drawn after it cover the globe, whose shape is too coarse near the camera. */
export const coverGlobe = new ClearCommand({ depth: 1, pass: Pass.CESIUM_3D_TILE })

interface Shared {
	rects: Untyped
	rectsFading: Untyped
	quads: Untyped
	heads: Untyped
	solid: Untyped
	holes: Untyped
	blended: Untyped
	corners: Corners
}

/** Tells the graphics card which corners make up the two triangles of a face. All tiles share it. */
class Corners {
	private readonly gl: WebGL2RenderingContext
	private readonly array: WebGLVertexArrayObject
	private readonly buffer: WebGLBuffer
	private readonly multi: Untyped
	private room = 0
	readonly type = WebGL2RenderingContext.UNSIGNED_INT

	constructor(context: Untyped) {
		this.gl = context._gl
		this.array = this.gl.createVertexArray()!
		this.buffer = this.gl.createBuffer()!
		this.multi = this.gl.getExtension('WEBGL_multi_draw')
	}

	/** Makes sure that tiles with this many faces can be drawn. */
	reserve(faces: number) {
		if (faces <= this.room) return
		const { gl } = this
		this.room = 2 ** Math.ceil(Math.log2(Math.max(faces, 65536)))
		const data = new Uint32Array(this.room * 6)
		for (let i = 0, v = 0; v < data.length; i += 4) {
			data[v++] = i
			data[v++] = i + 1
			data[v++] = i + 2
			data[v++] = i + 2
			data[v++] = i + 1
			data[v++] = i + 3
		}
		gl.bindVertexArray(this.array)
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffer)
		gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data, gl.STATIC_DRAW)
		gl.bindVertexArray(null)
	}

	leave() {
		this.gl.bindVertexArray(null)
	}

	draw({ counts, offsets, length }: Runs) {
		const { gl, multi } = this
		gl.bindVertexArray(this.array)
		if (multi) multi.multiDrawElementsWEBGL(gl.TRIANGLES, counts, 0, gl.UNSIGNED_INT, offsets, 0, length)
		else for (let i = 0; i < length; i++) gl.drawElements(gl.TRIANGLES, counts[i], gl.UNSIGNED_INT, offsets[i])
	}
}

/**
 * The faces that a command draws this time, as runs of faces that lie next to each other.
 * Cesium takes this for a vertex array. It can only draw one run at a time, so all of them are drawn when it gets ready for that, and nothing is left for it.
 */
class Runs {
	counts = new Int32Array(8)
	offsets = new Int32Array(8)
	length = 0
	readonly indexBuffer: object
	private end = -1

	constructor(private readonly corners: Corners) {
		this.indexBuffer = { bytesPerIndex: 4, numberOfIndices: 0, indexDatatype: corners.type }
	}

	clear() {
		this.length = 0
		this.end = -1
	}

	add(from: number, to: number) {
		if (from === to) return
		if (from === this.end) this.counts[this.length - 1] += (to - from) * 6
		else {
			if (this.length === this.counts.length) {
				const more = (old: Int32Array) => {
					const longer = new Int32Array(old.length * 2)
					longer.set(old)
					return longer
				}
				this.counts = more(this.counts)
				this.offsets = more(this.offsets)
			}
			this.counts[this.length] = (to - from) * 6
			this.offsets[this.length++] = from * 24
		}
		this.end = to
	}

	_bind() {
		this.corners.draw(this)
	}

	_unBind() {
		this.corners.leave()
	}
}

/** What all tiles need: programs, settings and the picture with all block textures. */
export class BlockLook {
	shared?: Shared
	private texture?: Untyped
	private picture?: ImageBitmap
	/** Colour of the air far away. */
	readonly haze = new Cartesian3(0.66, 0.78, 0.92)
	/** How much of it there is per metre. From high up one looks through less of it. */
	thin = 0
	/** How strongly roads are painted on the ground. */
	roads = 0

	constructor(private columns = 32) {}

	async load(url: string, columns: number) {
		const response = await fetch(url)
		if (!response.ok) throw new Error(`Textures: ${response.status}`)
		const picture = await createImageBitmap(await response.blob(), {
			premultiplyAlpha: 'none',
			colorSpaceConversion: 'none',
		})
		this.columns = columns
		this.picture = picture
	}

	private usual?: Untyped
	private usualData?: 'asked' | ArrayBuffer
	/** The game's usual player, for heads whose own picture is not there yet. */
	get usualHead() {
		if (!this.usualData) {
			this.usualData = 'asked'
			fetch('/tiles/heads/player.bin')
				.then(async (r) => {
					if (r.ok) this.usualData = await r.arrayBuffer()
				})
				.catch(() => setTimeout(() => (this.usualData = undefined), 30_000))
		}
		return this.usual
	}

	/** @return whether there is something to draw with */
	prepare(context: Untyped): boolean {
		if (this.usualData instanceof ArrayBuffer && !this.usual)
			this.usual = headTexture(context, new Uint8Array(this.usualData))
		if (this.picture) {
			this.texture?.destroy()
			this.texture = new Texture({
				context,
				source: this.picture,
				flipY: false,
				preMultiplyAlpha: false,
				sampler: new Sampler({
					minificationFilter: TextureMinificationFilter.NEAREST_MIPMAP_NEAREST,
					magnificationFilter: TextureMagnificationFilter.NEAREST,
				}),
			})
			this.texture.generateMipmap()
			this.picture = undefined
		}
		if (!this.texture) return false
		if (this.shared) return true
		const program = (vertex: string, discards: boolean) =>
			ShaderProgram.fromCache({
				context,
				vertexShaderSource: vertex,
				fragmentShaderSource: fragment(this.columns, discards),
				attributeLocations: {},
			})
		// claims and roads are painted onto everything with this mark
		const mark = {
			stencilTest: StencilConstants.setCesium3DTileBit(),
			stencilMask: StencilConstants.CESIUM_3D_TILE_MASK,
		}
		this.shared = {
			corners: new Corners(context),
			rects: program(RECTS, false),
			rectsFading: program(RECTS, true),
			quads: program(QUADS, true),
			heads: ShaderProgram.fromCache({
				context,
				vertexShaderSource: QUADS,
				fragmentShaderSource: fragment(1, true, true),
				attributeLocations: {},
			}),
			solid: RenderState.fromCache({ cull: { enabled: true }, depthTest: { enabled: true }, ...mark }),
			// a little closer, because some lie in the same place as a solid face: the green edge on the side of a grass block
			holes: RenderState.fromCache({
				cull: { enabled: true },
				depthTest: { enabled: true },
				polygonOffset: { enabled: true, factor: -1, units: -4 },
				...mark,
			}),
			blended: RenderState.fromCache({
				cull: { enabled: true },
				depthTest: { enabled: true },
				depthMask: false,
				blending: BlendingState.ALPHA_BLEND,
			}),
		}
		return true
	}

	get blocks() {
		return this.texture
	}
}

/** Puts pictures of heads into one texture. */
function headTexture(context: Untyped, from: Uint8Array) {
	const size = HEAD_WIDTH * HEAD_HEIGHT * 4
	const count = Math.min(from.length / size, HEAD_ROWS * HEAD_COLUMNS)
	const power = (n: number) => 2 ** Math.ceil(Math.log2(n))
	const columns = power(Math.ceil(count / HEAD_ROWS))
	const width = columns * HEAD_WIDTH
	const height = power(Math.min(count, HEAD_ROWS)) * HEAD_HEIGHT
	const all = new Uint8Array(width * height * 4)
	const line = HEAD_WIDTH * 4
	for (let i = 0; i < count; i++)
		for (let y = 0; y < HEAD_HEIGHT; y++)
			all.set(
				from.subarray(i * size + y * line, i * size + (y + 1) * line),
				(((i % HEAD_ROWS) * HEAD_HEIGHT + y) * columns + Math.floor(i / HEAD_ROWS)) * line,
			)
	const texture = new Texture({
		context,
		width,
		height,
		flipY: false,
		preMultiplyAlpha: false,
		source: { width, height, arrayBufferView: all },
		sampler: new Sampler({
			minificationFilter: TextureMinificationFilter.NEAREST_MIPMAP_NEAREST,
			magnificationFilter: TextureMagnificationFilter.NEAREST,
		}),
	})
	texture.generateMipmap()
	return texture
}

/** Faces of one shape in the memory of the graphics card. */
class Faces {
	readonly count: number
	readonly starts: Uint32Array[]
	readonly bytes: number
	texture?: Untyped
	private pending?: FaceData

	constructor(data: FaceData) {
		this.count = data.count
		this.starts = data.starts
		this.bytes = data.data.byteLength
		this.pending = data
	}

	upload(context: Untyped) {
		if (!this.pending) return
		const { data, width, height } = this.pending
		this.texture = new Texture({
			context,
			width,
			height,
			pixelFormat: PixelFormat.RGBA_INTEGER,
			pixelDatatype: PixelDatatype.UNSIGNED_INT,
			flipY: false,
			source: { width, height, arrayBufferView: data },
			sampler: Sampler.NEAREST,
		})
		this.pending = undefined
	}

	destroy() {
		this.texture?.destroy()
		this.texture = this.pending = undefined
	}
}

/** One tile in the memory of the graphics card. */
export class GpuTile {
	bytes: number
	/** Where it is, to find the roads there. */
	square?: { x: number; z: number; level: number; build: boolean }
	/** Roads on it: still to be asked for (undefined), on their way, there, or none. */
	roads?: 'waiting' | 'none' | { picture?: ImageBitmap; texture?: Untyped; since: number }
	readonly sphere: BoundingSphere
	readonly matrix: Matrix4
	readonly axes: Cartesian3[]
	/** From earth-centred positions to cells and vertical units. */
	readonly toLocal: ReturnType<typeof inverse>
	/** Number of items that show it; it must not be removed before. */
	users = 0
	/** Name of its file, for builds. */
	name?: string
	/** Number of quads that belong to heads. */
	readonly headCount: number
	/** Upward faces, to look up heights. */
	readonly tops: DataView
	/** What else tells solid from air: downward faces, and the surface of water and glass, with 1 for those facing up. */
	private readonly others: [DataView, number][]
	readonly rects?: Faces
	readonly quads?: Faces
	readonly heads?: Faces
	/** Its chunks, to find out which can be seen. */
	readonly boxes: Boxes
	/** The pictures on its heads, once one of them was close: on their way, there, or not to be had. */
	pictures?: 'waiting' | 'none' | { data?: ArrayBuffer; texture?: Untyped }
	readonly mesh: Omit<PackedMesh, 'chunks'>

	constructor(
		{ chunks, ...mesh }: PackedMesh,
		readonly size: number,
	) {
		this.mesh = mesh
		this.headCount = mesh.headCount
		this.rects = chunks.rects && new Faces(chunks.rects)
		this.quads = chunks.quads && new Faces(chunks.quads)
		this.heads = chunks.heads && new Faces(chunks.heads)
		this.bytes = (this.rects?.bytes ?? 0) + (this.quads?.bytes ?? 0) + (this.heads?.bytes ?? 0)
		this.tops = new DataView(chunks.tops)
		this.others = chunks.below.map((faces, i) => [new DataView(faces), i === 2 ? 1 : 0])
		this.boxes = {
			origin: mesh.origin,
			axes: mesh.axes,
			boxes: chunks.boxes,
			seen: new Float64Array(chunks.boxes.length / 6).fill(-Infinity),
			known: new Uint8Array(chunks.boxes.length / 6),
			picture: -1,
		}
		this.axes = [0, 3, 6, 9].map((i) => Cartesian3.fromArray(mesh.axes, i))
		this.toLocal = inverse([...mesh.origin, ...mesh.axes])
		this.matrix = Matrix4.fromTranslation(Cartesian3.fromArray(mesh.origin))
		this.sphere = this.sphereOf([0, 0, size, size])
	}

	/** Earth-centred position of a point, in cells and vertical units from the corner. */
	position(x: number, y: number, z: number): Cartesian3 {
		const a = this.mesh.axes
		const p = [0, 1, 2].map((i) => this.mesh.origin[i] + a[i] * x + a[3 + i] * y + a[6 + i] * z + a[9 + i] * x * z)
		return new Cartesian3(p[0], p[1], p[2])
	}

	sphereOf([w, n, e, s]: Clip): BoundingSphere {
		const points = [w - 1, e + 1].flatMap((x) =>
			[n - 1, s + 1].flatMap((z) => [this.mesh.lo, this.mesh.hi].map((y) => this.position(x, y, z))),
		)
		return BoundingSphere.fromPoints(points)
	}

	/** Highest whole block face at a point, in vertical units. */
	topAt(x: number, z: number): number | undefined {
		let best = -1
		for (let i = 0; i < this.tops.byteLength; i += RECT_BYTES) {
			const a = this.tops.getUint8(i + 4)
			const b = this.tops.getUint16(i + 2, true)
			if (x < a || z < b || x > a + this.tops.getUint8(i + 5) + 1 || z > b + this.tops.getUint8(i + 6) + 1)
				continue
			best = Math.max(best, this.tops.getUint16(i, true))
		}
		return best < 0 ? undefined : best / 16
	}

	/**
	 * What is above a point, in cells and vertical units: from inside something solid, the first level face upwards is one that is seen from above.
	 * @return how high the solid part reaches if the point is in one, or null in the air; undefined if there is nothing in this column
	 */
	solidAt(x: number, y: number, z: number): number | null | undefined {
		let first = Infinity
		let up = 0
		let any = false
		const see = (height: number, facesUp: number) => {
			any = true
			if (height > y && (height < first || (height === first && !facesUp))) [first, up] = [height, facesUp]
		}
		for (const [faces, facesUp] of [[this.tops, 1], ...this.others] as [DataView, number][])
			for (let i = 0; i < faces.byteLength; i += RECT_BYTES) {
				const a = faces.getUint8(i + 4)
				const b = faces.getUint16(i + 2, true)
				if (x >= a && z >= b && x < a + faces.getUint8(i + 5) + 1 && z < b + faces.getUint8(i + 6) + 1)
					see(faces.getUint16(i, true) / 16, facesUp)
			}
		const { flats } = this.mesh
		if (flats)
			for (let i = 0; i < flats.length; i += 6)
				if (x >= flats[i] && z >= flats[i + 1] && x < flats[i + 2] && z < flats[i + 3])
					see(flats[i + 4], flats[i + 5])
		return !any ? undefined : up ? first : null
	}

	upload(context: Untyped, { corners }: Shared) {
		for (const faces of [this.rects, this.quads, this.heads])
			if (faces) {
				faces.upload(context)
				corners.reserve(faces.count)
			}
	}

	/** Sends the pictures of its heads to the graphics card. */
	uploadPictures(context: Untyped): number {
		const { pictures } = this
		if (typeof pictures !== 'object' || !pictures.data) return 0
		pictures.texture = headTexture(context, new Uint8Array(pictures.data))
		const bytes = (pictures.data.byteLength * 4) / 3
		pictures.data = undefined
		this.bytes += bytes
		return bytes
	}

	/** Its pictures of heads, if they are there. */
	get portrayed() {
		return typeof this.pictures === 'object' ? this.pictures.texture : undefined
	}

	/** Sends the picture with roads to the graphics card. */
	uploadRoads(context: Untyped, now: number): number {
		const { roads } = this
		if (typeof roads !== 'object' || !roads.picture) return 0
		const { picture } = roads
		const bytes = (picture.width * picture.height * 16) / 3
		roads.texture = new Texture({
			context,
			source: picture,
			flipY: false,
			preMultiplyAlpha: false,
			sampler: new Sampler({
				minificationFilter: TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
				magnificationFilter: TextureMagnificationFilter.LINEAR,
				maximumAnisotropy: 8,
			}),
		})
		roads.texture.generateMipmap()
		picture.close()
		roads.picture = undefined
		roads.since = now
		this.bytes += bytes
		return bytes
	}

	/** How strongly its roads are painted: they fade in, unless they came together with the tile. */
	roadStrength(now: number): number {
		const { roads } = this
		return typeof roads === 'object' && roads.texture ? Math.max(0, Math.min(1, (now - roads.since) / 300)) : 0
	}

	destroy() {
		this.rects?.destroy()
		this.quads?.destroy()
		this.heads?.destroy()
		if (typeof this.pictures === 'object') this.pictures.texture?.destroy()
		this.pictures = 'none'
		if (typeof this.roads === 'object') {
			this.roads.picture?.close()
			this.roads.texture?.destroy()
		}
		this.roads = 'none'
	}
}

type Part = 'all' | 'sides' | 'top' | 'quads' | 'heads'

/** A tile, or part of it, as it is drawn now. */
export class Item {
	/** How far the change is, and whether this appears (1), disappears (-1) or just stays (0). */
	readonly fade = new Cartesian2(1, 0)
	/** Size of the coarser blocks whose shape it has, in cells and vertical units, and how much of its own shape it has. */
	readonly grow = new Cartesian3(1, 1, 1)
	private road = 0
	private commands: { command: Untyped; kind: number; part: Part; runs: Runs }[] = []
	/** Which chunks are drawn this time. */
	private readonly chosen: Uint8Array
	private readonly sphere: BoundingSphere
	private readonly clip: Cartesian4

	constructor(
		readonly tile: GpuTile,
		clip?: Clip,
	) {
		const whole: Clip = [0, 0, tile.size, tile.size]
		tile.users++
		this.sphere = clip ? tile.sphereOf(clip) : tile.sphere
		this.clip = Cartesian4.fromArray([...(clip ?? whole)])
		this.chosen = new Uint8Array(tile.boxes.seen.length)
	}

	private build(look: BlockLook) {
		const { mesh, axes } = this.tile
		const { shared } = look
		const size = new Cartesian2(mesh.cell, mesh.unit)
		const add = (kind: number, part: Part) => {
			const runs = new Runs(shared!.corners)
			const faces = part === 'heads' || part === 'quads' ? this.tile[part]! : this.tile.rects!
			const program =
				part === 'heads'
					? shared!.heads
					: part === 'quads'
						? shared!.quads
						: kind
							? shared!.rectsFading
							: shared!.rects
			const cutoff = kind === 1 ? 0.5 : 0
			const bare = kind === 1 && part !== 'sides' // no roads on leaves, but on the green edge of a step in the ground
			const command = new DrawCommand({
				boundingVolume: this.sphere,
				modelMatrix: this.tile.matrix,
				primitiveType: PrimitiveType.TRIANGLES,
				count: 0, // see Runs
				vertexArray: runs,
				shaderProgram: program,
				owner: this,
				pass: kind === 2 ? Pass.TRANSLUCENT : Pass.CESIUM_3D_TILE,
				renderState: kind === 2 ? shared!.blended : kind ? shared!.holes : shared!.solid,
				uniformMap: {
					u_faces: () => faces.texture,
					u_count: () => faces.count,
					u_east: () => axes[0],
					u_up: () => axes[1],
					u_south: () => axes[2],
					u_twist: () => axes[3],
					u_clip: () => this.clip,
					u_size: () => size,
					u_blocks: () => (part !== 'heads' ? look.blocks : (this.tile.portrayed ?? look.usualHead)),
					u_known: () => !!this.tile.portrayed,
					u_fade: () => this.fade,
					u_grow: () => this.grow,
					u_cutoff: () => cutoff,
					u_road: () => (bare ? 0 : this.road),
					u_roads: () => (typeof this.tile.roads === 'object' && this.tile.roads.texture) || look.blocks,
					u_haze: () => look.haze,
					u_thin: () => look.thin,
				},
			})
			this.commands.push({ command, kind, part, runs })
		}
		for (let kind = 0; kind < 3; kind++) {
			const n = mesh.rectCounts.slice(kind * 6, kind * 6 + 6)
			const sides = n.slice(0, 5).some(Boolean)
			if (kind !== 1) {
				if (sides || n[5]) add(kind, 'all')
			} else {
				if (sides) add(kind, 'sides')
				if (n[5]) add(kind, 'top')
			}
			if (mesh.quadCounts[kind]) add(kind, 'quads')
		}
		if (this.tile.headCount) add(1, 'heads')
	}

	/** @param camera position of the camera in cells and vertical units from the tile's corner */
	draw(frameState: Untyped, look: BlockLook, culling: Culling, camera: Cartesian3, now: number) {
		const { tile, chosen, clip, grow } = this
		const shared = look.shared!
		this.road = look.roads && look.roads * tile.roadStrength(now)
		if (frameState.cullingVolume.computeVisibility(this.sphere) === Intersect.OUTSIDE) return
		if (!this.commands.length) this.build(look)
		// blocks that change may be as far away from their place as half of a coarser one
		const more = this.fade.y ? Math.max(grow.x, grow.y) / 2 : 0
		culling.find(tile.boxes, more, chosen, now)
		for (const { runs } of this.commands) runs.clear()
		const { boxes } = tile.boxes
		const at = [camera.x, camera.y, camera.z]
		const margin = more + 0.1
		for (let c = 0; c < chosen.length; c++) {
			if (!chosen[c]) continue
			const b = c * 6
			if (boxes[b] > clip.z || boxes[b + 3] < clip.x || boxes[b + 2] > clip.w || boxes[b + 5] < clip.y) continue
			// which sides can be seen, in the order of SIDES
			let sides = 0
			for (let i = 0; i < 6; i++) {
				const axis = SIDES[i] >> 1
				if (SIDES[i] & 1 ? at[axis] > boxes[b + axis] - margin : at[axis] < boxes[b + 3 + axis] + margin)
					sides |= 1 << i
			}
			for (const { kind, part, runs } of this.commands) {
				if (part === 'heads') continue
				if (part === 'quads') {
					const starts = tile.quads!.starts[kind]
					const s = c * QUAD_WAYS
					for (let i = 0; i < 6; i++) if (sides & (1 << i)) runs.add(starts[s + i], starts[s + i + 1])
					runs.add(starts[s + 6], starts[s + 7])
				} else {
					const starts = tile.rects!.starts[kind]
					const s = c * RECT_WAYS
					for (let i = part === 'top' ? 5 : 0; i < (part === 'sides' ? 5 : 6); i++)
						if (sides & (1 << i)) runs.add(starts[s + i], starts[s + i + 1])
				}
			}
		}
		for (const { command, kind, part, runs } of this.commands) {
			if (part === 'heads' && (tile.portrayed ?? look.usualHead)) runs.add(0, tile.headCount)
			if (!runs.length) continue
			if (!kind && part === 'all') {
				const program = this.fade.y ? shared.rectsFading : shared.rects
				// changing a command makes Cesium prepare it again
				if (command.shaderProgram !== program) command.shaderProgram = program
			}
			frameState.commandList.push(command)
		}
	}

	release() {
		this.tile.users--
	}
}
