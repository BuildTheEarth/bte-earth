import type { Viewer } from 'cesium'
import type { Pace } from './pace'
import type { MinecraftWorld } from './world/world'

/** Phones have less memory and slower graphics than computers. */
export const PHONE = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820

/** Below this many frames per second, or above this many milliseconds of the graphics card for one, the map gets simpler. */
const SLOW = 40
const HEAVY = 20
/** Loading takes time as well, which soon passes: only a map that hardly moves gets simpler meanwhile. */
const SLOW_LOADING = 24
/** There is room for more detail from here on. */
const FAST = 50
const LIGHT = 9

/** Lowers the detail of the world while it is too much for this device, and brings it back when there is room. */
export class Quality {
	/** Largest size of a block in pixels before it is split; higher is coarser. */
	private readonly best = PHONE ? 7 : 4
	private readonly worst = PHONE ? 18 : 12
	adapt = true
	/** Whether something was still loading at the last check. */
	private loading = true
	/** Pixels per point of the page: sharper than two cannot be seen. */
	private readonly sharp = Math.min(devicePixelRatio, 2) / devicePixelRatio
	private readonly blurry = Math.min(devicePixelRatio, 1) / devicePixelRatio

	constructor(
		private readonly viewer: Viewer,
		private readonly world: MinecraftWorld,
		private readonly pace: Pace,
	) {
		world.setDetail(this.best)
		viewer.resolutionScale = this.sharp
		document.addEventListener('visibilitychange', () => pace.takeSpeed())
		setInterval(() => this.check(), 3000)
	}

	private check() {
		const { viewer, world } = this
		const fps = this.pace.takeSpeed()
		const slow = this.loading || world.waiting() ? SLOW_LOADING : SLOW
		this.loading = world.waiting() > 0
		if (!this.adapt || document.hidden || fps === undefined) return
		const { gpu } = this.pace
		const scale = viewer.resolutionScale
		if (fps < slow || (gpu ?? 0) > HEAVY) {
			// fewer pixels first: that shows least
			if (scale > this.blurry) viewer.resolutionScale = Math.max(this.blurry, scale * 0.75)
			else world.setDetail(Math.min(this.worst, world.detail * 1.3))
		} else if (fps > FAST && (gpu ?? 0) < LIGHT) {
			if (world.detail > this.best) world.setDetail(Math.max(this.best, world.detail / 1.1))
			else if (scale < this.sharp) viewer.resolutionScale = Math.min(this.sharp, scale * 1.1)
		}
	}
}
