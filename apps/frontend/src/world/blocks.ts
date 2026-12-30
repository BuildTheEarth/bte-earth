import * as Cesium from 'cesium'
import { BoundingSphere, Cartesian2, Cartesian3, Cartesian4, ComponentDatatype, Matrix4, PrimitiveType } from 'cesium'
import type { Untyped } from '../cesium-private'
import { inverse } from './frame'
import { QUAD_BYTES, RECT_BYTES, SIDES, type Mesh } from './mesh'
import { RECTS, QUADS, fragment, HEAD_ROWS, HEAD_COLUMNS, HEAD_WIDTH, HEAD_HEIGHT } from './shaders'

// The parts of Cesium that draw things are exported but have no types.
const {
	BlendingState,
	Buffer,
	BufferUsage,
	ClearCommand,
	DrawCommand,
	Pass,
	RenderState,
	Sampler,
	ShaderProgram,
	StencilConstants,
	Texture,
	TextureMagnificationFilter,
	TextureMinificationFilter,
	VertexArray,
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
	/** The four corners of a face. */
	corners: Untyped
}

const RECT_NAMES = { corner0: 0, planeAndB: 1, rect: 2, color: 3, layer: 4 }
const QUAD_NAMES = { corner0: 0, corners1: 1, corners2: 2, corners3: 3, uv1: 4, uv2: 5, color: 6, layer: 7 }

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
		const program = (vertex: string, discards: boolean, attributeLocations: object) =>
			ShaderProgram.fromCache({
				context,
				vertexShaderSource: vertex,
				fragmentShaderSource: fragment(this.columns, discards),
				attributeLocations,
			})
		// claims and roads are painted onto everything with this mark
		const mark = {
			stencilTest: StencilConstants.setCesium3DTileBit(),
			stencilMask: StencilConstants.CESIUM_3D_TILE_MASK,
		}
		const corners = Buffer.createVertexBuffer({
			context,
			typedArray: new Uint8Array([0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0]),
			usage: BufferUsage.STATIC_DRAW,
		})
		corners.vertexArrayDestroyable = false
		this.shared = {
			corners,
			rects: program(RECTS, false, RECT_NAMES),
			rectsFading: program(RECTS, true, RECT_NAMES),
			quads: program(QUADS, true, QUAD_NAMES),
			heads: ShaderProgram.fromCache({
				context,
				vertexShaderSource: QUADS,
				fragmentShaderSource: fragment(1, true, true),
				attributeLocations: QUAD_NAMES,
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
	private rects?: Untyped
	private quads?: Untyped
	private readonly arrays = new Map<string, Untyped>()
	private heads?: Untyped
	private pending?: { rects: ArrayBuffer; quads: ArrayBuffer }
	/** The pictures on its heads, once one of them was close: on their way, there, or not to be had. */
	pictures?: 'waiting' | 'none' | { data?: ArrayBuffer; texture?: Untyped }

	constructor(
		readonly mesh: Omit<Mesh, 'rects' | 'quads'>,
		rects: ArrayBuffer,
		quads: ArrayBuffer,
		readonly size: number,
	) {
		this.bytes = rects.byteLength + quads.byteLength + (mesh.heads?.byteLength ?? 0)
		this.pending = { rects, quads }
		this.headCount = (mesh.heads?.byteLength ?? 0) / QUAD_BYTES
		const before = mesh.rectCounts.slice(0, 5).reduce((a, b) => a + b, 0)
		this.tops = new DataView(rects.slice(before * RECT_BYTES, (before + mesh.rectCounts[5]) * RECT_BYTES))
		const side = (i: number) => {
			const from = mesh.rectCounts.slice(0, i).reduce((a, b) => a + b, 0)
			return new DataView(rects.slice(from * RECT_BYTES, (from + mesh.rectCounts[i]) * RECT_BYTES))
		}
		this.others = [
			[side(0), 0],
			[side(12), 0],
			[side(17), 1],
		]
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

	upload(context: Untyped) {
		if (!this.pending) return
		const make = (data: ArrayBuffer) =>
			data.byteLength
				? Buffer.createVertexBuffer({
						context,
						typedArray: new Uint8Array(data),
						usage: BufferUsage.STATIC_DRAW,
					})
				: undefined
		this.rects = make(this.pending.rects)
		this.quads = make(this.pending.quads)
		this.heads = this.mesh.heads && make(this.mesh.heads)
		this.mesh.heads = undefined
		for (const b of [this.rects, this.quads, this.heads]) if (b) b.vertexArrayDestroyable = false // several vertex arrays share it
		this.pending = undefined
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

	/** The faces from this one on. */
	array(context: Untyped, corners: Untyped, kind: 'rects' | 'quads' | 'heads', first: number) {
		const key = kind + first
		let array = this.arrays.get(key)
		if (!array) {
			const stride = kind === 'rects' ? RECT_BYTES : QUAD_BYTES
			const vertexBuffer = this[kind]
			const layout: [number, number, number][] =
				kind === 'rects'
					? [
							[2, ComponentDatatype.UNSIGNED_SHORT, 0],
							[4, ComponentDatatype.UNSIGNED_BYTE, 4],
							[4, ComponentDatatype.UNSIGNED_BYTE, 8],
							[2, ComponentDatatype.UNSIGNED_SHORT, 12],
						]
					: [
							[4, ComponentDatatype.UNSIGNED_SHORT, 0],
							[4, ComponentDatatype.UNSIGNED_SHORT, 8],
							[4, ComponentDatatype.UNSIGNED_SHORT, 16],
							[4, ComponentDatatype.UNSIGNED_BYTE, 24],
							[4, ComponentDatatype.UNSIGNED_BYTE, 28],
							[4, ComponentDatatype.UNSIGNED_BYTE, 32],
							[2, ComponentDatatype.UNSIGNED_SHORT, 36],
						]
			array = new VertexArray({
				context,
				attributes: [
					{
						index: 0,
						vertexBuffer: corners,
						componentsPerAttribute: 2,
						componentDatatype: ComponentDatatype.UNSIGNED_BYTE,
						strideInBytes: 4,
					},
					...layout.map(([componentsPerAttribute, componentDatatype, offset], index) => ({
						index: index + 1,
						vertexBuffer,
						componentsPerAttribute,
						componentDatatype,
						normalize: offset === (kind === 'rects' ? 8 : 32),
						offsetInBytes: first * stride + offset,
						strideInBytes: stride,
						instanceDivisor: 1,
					})),
				],
			})
			this.arrays.set(key, array)
		}
		return array
	}

	destroy() {
		for (const a of this.arrays.values()) a.destroy()
		this.arrays.clear()
		this.rects?.destroy()
		this.quads?.destroy()
		this.heads?.destroy()
		this.rects = this.quads = this.heads = undefined
		if (typeof this.pictures === 'object') this.pictures.texture?.destroy()
		this.pictures = 'none'
		if (typeof this.roads === 'object') {
			this.roads.picture?.close()
			this.roads.texture?.destroy()
		}
		this.roads = 'none'
	}
}

/** A tile, or part of it, as it is drawn now. */
export class Item {
	/** How far the change is, and whether this appears (1), disappears (-1) or just stays (0). */
	readonly fade = new Cartesian2(1, 0)
	/** Size of the coarser blocks whose shape it has, in cells and vertical units, and how much of its own shape it has. */
	readonly grow = new Cartesian3(1, 1, 1)
	private road = 0
	private commands: { command: Untyped; kind: number; part: 'sides' | 'top' | 'all' | 'quads' | 'heads' }[] = []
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
	}

	private build(look: BlockLook) {
		const { mesh, axes } = this.tile
		const { shared } = look
		const size = new Cartesian2(mesh.cell, mesh.unit)
		const add = (kind: number, part: 'sides' | 'top' | 'all' | 'quads' | 'heads') => {
			const cutoff = kind === 1 ? 0.5 : 0
			const bare = kind === 1 && part !== 'sides' // no roads on leaves, but on the green edge of a step in the ground
			const command = new DrawCommand({
				boundingVolume: this.sphere,
				modelMatrix: this.tile.matrix,
				primitiveType: PrimitiveType.TRIANGLE_STRIP,
				count: 4,
				owner: this,
				pass: kind === 2 ? Pass.TRANSLUCENT : Pass.CESIUM_3D_TILE,
				renderState: kind === 2 ? shared!.blended : kind ? shared!.holes : shared!.solid,
				uniformMap: {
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
			this.commands.push({ command, kind, part })
		}
		for (let kind = 0; kind < 3; kind++) {
			const n = mesh.rectCounts.slice(kind * 6, kind * 6 + 6)
			const sides = n.slice(0, 5).some(Boolean)
			if (kind === 2) {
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
	draw(frameState: Untyped, look: BlockLook, camera: Cartesian3) {
		const { tile } = this
		const { mesh } = tile
		const { context } = frameState
		const shared = look.shared!
		if (!this.commands.length) this.build(look)
		this.road = look.roads && look.roads * tile.roadStrength(performance.now())
		// which sides can be seen, in the order of SIDES
		const seen = SIDES.map((side) => {
			const at = [camera.x, camera.y, camera.z][side >> 1]
			const [lo, hi] = side >> 1 === 1 ? [mesh.lo, mesh.hi] : [0, tile.size]
			return side & 1 ? at > lo - 1 : at < hi + 1
		})
		const first = seen.indexOf(true)
		const last = seen.lastIndexOf(true, 4)
		for (const { command, kind, part } of this.commands) {
			let from = 0
			let count = 0
			if (part === 'heads') {
				if (tile.portrayed ?? look.usualHead) count = tile.headCount
			} else if (part === 'quads') {
				from = mesh.quadCounts.slice(0, kind).reduce((a, b) => a + b, 0)
				count = mesh.quadCounts[kind]
			} else {
				const [a, b] = part === 'all' ? [0, 5] : part === 'top' ? (seen[5] ? [5, 5] : [0, -1]) : [first, last]
				for (let i = 0; i < kind * 6 + a; i++) from += mesh.rectCounts[i]
				for (let i = a; i <= b; i++) count += mesh.rectCounts[kind * 6 + i]
			}
			if (!count) continue
			const array = tile.array(
				context,
				shared.corners,
				part === 'quads' || part === 'heads' ? part : 'rects',
				from,
			)
			const program =
				part === 'heads'
					? shared.heads
					: part === 'quads'
						? shared.quads
						: kind || this.fade.y
							? shared.rectsFading
							: shared.rects
			// changing a command makes Cesium prepare it again
			if (command.vertexArray !== array) command.vertexArray = array
			if (command.instanceCount !== count) command.instanceCount = count
			if (command.shaderProgram !== program) command.shaderProgram = program
			frameState.commandList.push(command)
		}
	}

	release() {
		this.tile.users--
	}
}
