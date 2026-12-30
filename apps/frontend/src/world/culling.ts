import * as Cesium from 'cesium'
import { Cartesian3, type PerspectiveFrustum, type Scene } from 'cesium'
import type { Untyped } from '../cesium-private'

const { Framebuffer, PixelFormat, RenderState, Sampler, Texture } = Cesium as Untyped

/** Pixels per side of the squares in which the depth of the picture is remembered, at least, and how many of those fit next to each other. */
const PIXELS = 8
const SQUARES = 256
/** What was seen a moment ago is still drawn, so that nothing blinks at the edge of what hides it. */
const LINGER_MS = 400
const DEPTHS = 0xffffff
/** Squares are looked at in blocks of this many by this many where possible. */
const BLOCK = 8

/** The farthest depth in each square of the picture, in three bytes. */
const FARTHEST = `
uniform highp sampler2D u_depth;
uniform int u_pixels;
void main() {
  ivec2 from = ivec2(gl_FragCoord.xy) * u_pixels, end = min(from + u_pixels, textureSize(u_depth, 0));
  float far = 0.0;
  for (int y = from.y; y < end.y; y++)
    for (int x = from.x; x < end.x; x++) far = max(far, texelFetch(u_depth, ivec2(x, y), 0).r);
  uint v = uint(far * ${DEPTHS}.0);
  out_FragColor = vec4(float(v & 255u), float((v >> 8) & 255u), float(v >> 16), 255.0) / 255.0;
}`

/** From where, and in which direction, a picture was taken: the rows of the matrix that turn the world into it. */
interface View {
	position: Cartesian3
	/** To the right, up and forward; the first two such that the edges of the screen are at the distance. */
	rows: number[]
}
interface Seen extends View {
	depths: Uint32Array
	/** Largest and smallest depth of each block of squares. */
	blocks: Uint32Array
	wide: number
	high: number
	/** Share of the screen's width and height that one square takes. */
	stepX: number
	stepY: number
	near: number
	/** Turns distances into the logarithmic depths of Cesium. */
	log: number
}
/** What Culling has to know about a tile. */
export interface Boxes {
	origin: number[]
	axes: number[]
	/** West, bottom, north, east, top and south of each chunk. */
	boxes: Float32Array
	/** When each chunk was last seen, and what the newest picture told about it: nothing yet, seen or hidden. */
	seen: Float64Array
	known: Uint8Array
	/** Which picture that was. */
	picture: number
}
const SEEN = 1
const HIDDEN = 2

const viewOf = ({ camera }: Scene): View => {
	const { rightWC: r, upWC: u, directionWC: d, positionWC, frustum } = camera
	const { fovy, aspectRatio } = frustum as PerspectiveFrustum
	const tall = 1 / Math.tan(fovy! / 2)
	const wide = tall / aspectRatio!
	return {
		position: positionWC.clone(),
		rows: [r.x * wide, r.y * wide, r.z * wide, u.x * tall, u.y * tall, u.z * tall, d.x, d.y, d.z],
	}
}

/**
 * Finds the parts of tiles that are in the picture and not behind something else.
 * What hides other things is read back from the picture before, which takes a frame or two to arrive.
 */
export class Culling {
	/** For the checks: everything in view is drawn if this is off. */
	hides = true
	private view!: View
	private last?: Seen
	/** Whether the camera is still where it was then. */
	private same = false
	/** How many metres it is away from there. */
	private moved = 0
	/** Goes up when what is known about chunks is out of date. */
	private picture = 0
	private asked?: { fence: WebGLSync; what: Omit<Seen, 'depths' | 'blocks'> }
	private buffer?: WebGLBuffer
	private size = 0
	private small?: { texture: Untyped; framebuffer: Untyped; command: Untyped; wide: number; high: number }
	private pixels = PIXELS
	private depth?: Untyped
	/** One tile seen from a view: for each row what its corner, a cell to the east, a unit up, a cell to the south and x * z add. */
	private readonly now = new Float64Array(15)
	private readonly then = new Float64Array(15)
	private readonly at = new Float64Array(24)
	private readonly planes = new Float64Array(25)

	constructor(private readonly scene: Scene) {
		scene.postRender.addEventListener(() => this.ask())
	}

	/** Call it before the tiles of a frame. */
	start() {
		this.view = viewOf(this.scene)
		if (this.asked) this.receive()
		const { view, last, same } = this
		this.same = !!last && last.position.equals(view.position) && last.rows.every((v, i) => v === view.rows[i])
		// from another place, other things are hidden
		const moved = last ? Cartesian3.distance(last.position, view.position) : 0
		if (same !== this.same || moved !== this.moved) this.picture++
		this.moved = moved
	}

	/** Has the depth of the picture that was just drawn sent back. */
	private ask() {
		if (this.asked || !this.hides || !this.view) return
		const scene = this.scene as Untyped
		const { context, frameState } = scene
		const splits: number[] = frameState.frustumSplits
		const depth = scene._view.globeDepth?.depthStencilTexture
		// with more than one part of the distance, each would have a depth of its own
		if (!depth || splits.length !== 2 || !frameState.useLogDepth) return void (this.last = undefined)
		this.depth = depth
		const pixels = Math.max(PIXELS, Math.ceil(Math.max(depth.width, depth.height) / SQUARES))
		const wide = Math.ceil(depth.width / pixels)
		const high = Math.ceil(depth.height / pixels)
		if (this.small?.wide !== wide || this.small.high !== high) this.make(context, wide, high)
		this.pixels = pixels
		this.small!.command.execute(context)
		const gl: WebGL2RenderingContext = context._gl
		this.small!.framebuffer._bind()
		this.buffer ??= gl.createBuffer()
		gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer)
		if (this.size !== wide * high * 4)
			gl.bufferData(gl.PIXEL_PACK_BUFFER, (this.size = wide * high * 4), gl.STREAM_READ)
		gl.readPixels(0, 0, wide, high, gl.RGBA, gl.UNSIGNED_BYTE, 0)
		gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
		this.small!.framebuffer._unBind()
		context._currentFramebuffer = undefined
		const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!
		gl.flush()
		const [near, far] = splits
		this.asked = {
			fence,
			what: {
				...viewOf(this.scene),
				wide,
				high,
				stepX: (2 * pixels) / depth.width,
				stepY: (2 * pixels) / depth.height,
				near,
				log: DEPTHS / Math.log2(far - near + 1),
			},
		}
	}

	private make(context: Untyped, wide: number, high: number) {
		this.small?.framebuffer.destroy()
		this.small?.command.shaderProgram.destroy()
		const texture = new Texture({
			context,
			width: wide,
			height: high,
			pixelFormat: PixelFormat.RGBA,
			sampler: Sampler.NEAREST,
		})
		const framebuffer = new Framebuffer({ context, colorTextures: [texture] })
		const command = context.createViewportQuadCommand(FARTHEST, {
			framebuffer,
			renderState: RenderState.fromCache({ viewport: { x: 0, y: 0, width: wide, height: high } }),
			uniformMap: { u_depth: () => this.depth, u_pixels: () => this.pixels },
			owner: this,
		})
		this.small = { texture, framebuffer, command, wide, high }
	}

	private receive() {
		const { fence, what } = this.asked!
		const gl: WebGL2RenderingContext = (this.scene as Untyped).context._gl
		if (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) return
		gl.deleteSync(fence)
		this.asked = undefined
		const { wide, high } = what
		const across = Math.ceil(wide / BLOCK)
		const depths = this.last?.depths.length === wide * high ? this.last.depths : new Uint32Array(wide * high)
		const blocks = new Uint32Array(across * Math.ceil(high / BLOCK) * 2)
		gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer!)
		gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, depths)
		gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
		for (let i = 1; i < blocks.length; i += 2) blocks[i] = DEPTHS
		for (let y = 0, i = 0; y < high; y++)
			for (let x = 0; x < wide; x++, i++) {
				const d = (depths[i] &= DEPTHS) // the fourth byte is not used
				const b = (Math.floor(y / BLOCK) * across + Math.floor(x / BLOCK)) * 2
				if (d > blocks[b]) blocks[b] = d
				if (d < blocks[b + 1]) blocks[b + 1] = d
			}
		this.last = { ...what, depths, blocks }
		this.picture++
	}

	private relate({ origin, axes }: Boxes, { position, rows }: View, out: Float64Array) {
		const x = origin[0] - position.x
		const y = origin[1] - position.y
		const z = origin[2] - position.z
		for (let r = 0; r < 3; r++) {
			const a = rows[r * 3]
			const b = rows[r * 3 + 1]
			const c = rows[r * 3 + 2]
			out[r * 5] = a * x + b * y + c * z
			for (let k = 0; k < 4; k++) out[r * 5 + 1 + k] = a * axes[k * 3] + b * axes[k * 3 + 1] + c * axes[k * 3 + 2]
		}
	}

	/** Works out where the corners of a box are on the screen: sideways, upwards and away. */
	private corners(m: Float64Array, b: Float32Array, i: number) {
		const { at } = this
		for (let c = 0; c < 8; c++) {
			const x = c & 1 ? b[i + 3] + 0.1 : b[i] - 0.1
			const y = c & 2 ? b[i + 4] + 0.1 : b[i + 1] - 0.1
			const z = c & 4 ? b[i + 5] + 0.1 : b[i + 2] - 0.1
			for (let r = 0; r < 3; r++) {
				const k = r * 5
				at[c * 3 + r] = m[k] + m[k + 1] * x + m[k + 2] * y + m[k + 3] * z + m[k + 4] * x * z
			}
		}
	}

	/**
	 * Marks the chunks of a tile that have to be drawn.
	 * @param more how many cells its blocks may be away from their place while they change
	 */
	find(tile: Boxes, more: number, out: Uint8Array, time: number) {
		const { boxes, seen, known } = tile
		const last = this.hides && !more ? this.last : undefined
		this.relate(tile, this.view, this.now)
		this.edges()
		if (last) {
			this.relate(tile, last, this.then)
			if (tile.picture !== this.picture) known.fill(0)
			tile.picture = this.picture
		}
		for (let i = 0; i < out.length; i++) {
			out[i] = this.inView(boxes, i * 6, 0.1 + more) ? 1 : 0
			if (!out[i] || !last) continue
			if (!known[i]) {
				this.corners(this.then, boxes, i * 6)
				known[i] = this.behind(last) ? HIDDEN : SEEN
			}
			if (known[i] === SEEN) seen[i] = time
			else if (time - seen[i] > LINGER_MS) out[i] = 0
		}
	}

	/** Distances from the edges of the picture: left, right, bottom, top and behind the camera. */
	private edges() {
		const { now, planes } = this
		for (let k = 0; k < 5; k++) {
			const away = now[10 + k]
			planes[k] = away + now[k]
			planes[5 + k] = away - now[k]
			planes[10 + k] = away + now[5 + k]
			planes[15 + k] = away - now[5 + k]
			planes[20 + k] = away
		}
	}

	private inView(b: Float32Array, i: number, more: number): boolean {
		const { planes } = this
		const x = (b[i] + b[i + 3]) / 2
		const y = (b[i + 1] + b[i + 4]) / 2
		const z = (b[i + 2] + b[i + 5]) / 2
		const dx = b[i + 3] - x + more
		const dy = b[i + 4] - y + more
		const dz = b[i + 5] - z + more
		for (let p = 0; p < 25; p += 5) {
			const twist = planes[p + 4]
			const middle = planes[p] + planes[p + 1] * x + planes[p + 2] * y + planes[p + 3] * z + twist * x * z
			const reach =
				Math.abs(planes[p + 1] + twist * z) * dx +
				Math.abs(planes[p + 2]) * dy +
				Math.abs(planes[p + 3] + twist * x) * dz +
				Math.abs(twist) * dx * dz
			if (middle + reach < 0) return false
		}
		return true
	}

	/** Whether all of a box was behind what the picture showed. */
	private behind(last: Seen): boolean {
		const { at } = this
		const { wide, high, stepX, stepY, near, log, rows } = last
		let west = Infinity
		let east = -Infinity
		let south = Infinity
		let north = -Infinity
		let nearest = Infinity
		for (let c = 0; c < 24; c += 3) {
			const away = at[c + 2]
			if (away <= near) return false
			const x = at[c] / away
			const y = at[c + 1] / away
			if (x < west) west = x
			if (x > east) east = x
			if (y < south) south = y
			if (y > north) north = y
			if (away < nearest) nearest = away
		}
		// nothing is known beside the picture, which matters once the camera has moved
		if (!this.same && (west < -1 || east > 1 || south < -1 || north > 1)) return false
		const depth = Math.log2(nearest - near + 1) * log - 2
		const { moved } = this
		// a little around it is looked at as well, because things shift
		let x0 = Math.floor((west + 1) / stepX) - 1
		let x1 = Math.floor((east + 1) / stepX) + 1
		let y0 = Math.floor((south + 1) / stepY) - 1
		let y1 = Math.floor((north + 1) / stepY) + 1
		let front = this.farther(last, x0, x1, y0, y1, depth)
		if (front < 0) return false
		if (!moved) return true
		// what hides it shifts more the closer it is, so the camera may see past it by now
		front = 2 ** (front / log) + near - 1
		if (moved > front / 2) return false
		const shift = moved / (front - moved)
		const moreX = Math.ceil((shift * Math.hypot(rows[0], rows[1], rows[2])) / stepX)
		const moreY = Math.ceil((shift * Math.hypot(rows[3], rows[4], rows[5])) / stepY)
		x0 -= moreX
		x1 += moreX
		y0 -= moreY
		y1 += moreY
		if (x0 < -1 || y0 < -1 || x1 > wide || y1 > high) return false
		return this.farther(last, x0, x1, y0, y1, depth) >= 0
	}

	/** The smallest depth in some squares, or -1 if one of them is not in front of a depth. */
	private farther(seen: Seen, x0: number, x1: number, y0: number, y1: number, depth: number): number {
		const { depths, blocks, wide, high } = seen
		const across = Math.ceil(wide / BLOCK)
		x0 = Math.max(0, x0)
		y0 = Math.max(0, y0)
		x1 = Math.min(wide - 1, x1)
		y1 = Math.min(high - 1, y1)
		let least = Infinity
		for (let top = y0; top <= y1; top = (Math.floor(top / BLOCK) + 1) * BLOCK) {
			const row = Math.floor(top / BLOCK)
			const bottom = Math.min(y1, row * BLOCK + BLOCK - 1)
			for (let left = x0; left <= x1; left = (Math.floor(left / BLOCK) + 1) * BLOCK) {
				const column = Math.floor(left / BLOCK)
				const b = (row * across + column) * 2
				if (blocks[b] < depth) {
					// the smallest of the whole block may be outside the squares, which only makes it more careful
					if (blocks[b + 1] < least) least = blocks[b + 1]
					continue
				}
				const right = Math.min(x1, column * BLOCK + BLOCK - 1)
				for (let y = top; y <= bottom; y++)
					for (let i = y * wide + left, last = y * wide + right; i <= last; i++) {
						if (depths[i] >= depth) return -1
						if (depths[i] < least) least = depths[i]
					}
			}
		}
		return least
	}
}
