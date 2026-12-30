import { Cartesian3, type Viewer } from 'cesium'
import { PHONE } from './quality'

/** After the last thing that happened, the map keeps drawing for this long, so that everything can fade and settle. */
const SETTLE_MS = 1000
/** While nothing happens it is still drawn this often, in case something was missed. */
const IDLE_MS = 1000
/** Clouds drift slowly, but never stop. */
const DRIFT_MS = 100
/** Share of the graphics card's time that the map takes at most, as long as that leaves enough frames for it to look smooth. */
const SHARE = 0.5
const SMOOTH = 60
/** The graphics card is timed once in this many frames. */
const TIMED = 8
/** A graphics card that had nothing to do runs slowly at first, which says nothing about what it can do. */
const WARM_MS = 500
/** Longer than this between two frames was a pause, not a slow frame. */
const PAUSE_MS = 400

/** What a map that stands still may be waiting for. */
export interface Activity {
	/** Whether something is loading, fading or moving. */
	busy: () => boolean
	/** Whether clouds can be seen. */
	drifts: () => boolean
}

/**
 * Decides when the map is drawn: only when something changes, and not more often than the graphics card can do with ease.
 * Fast screens would otherwise ask for hundreds of pictures a second, also of a map that nobody touches.
 */
export class Pace {
	/** Milliseconds that the graphics card needs for one picture; undefined if the browser does not tell. */
	gpu?: number
	/** Pictures that were drawn, and the time between the ones that followed each other. */
	frames = 0
	private busyTime = 0
	private busyFrames = 0
	/** Milliseconds between two pictures of the screen. */
	private screen = 1000 / 60
	private readonly gaps: number[] = []
	private lastCall = 0
	private drew = false
	private lastDrawn = -Infinity
	private until = 0
	/** Since when the map has been drawn without a pause. */
	private since = 0
	/** When the screen asked for the picture that was drawn last. */
	private lastTick = 0
	private failed = false
	private readonly at = { position: new Cartesian3(), direction: new Cartesian3(), up: new Cartesian3() }

	constructor(
		private readonly viewer: Viewer,
		private readonly activity: Activity,
	) {
		viewer.useDefaultRenderLoop = false
		viewer.scene.renderError.addEventListener(() => (this.failed = true)) // Cesium shows a message
		const wake = () => this.wake()
		for (const type of ['pointerdown', 'pointerup', 'wheel', 'keydown', 'keyup', 'click', 'resize'])
			addEventListener(type, wake, { capture: true, passive: true })
		addEventListener('pointermove', (event) => event.buttons && wake(), { capture: true, passive: true })
		document.addEventListener('visibilitychange', wake)
		this.timeGpu()
		this.wake()
		requestAnimationFrame((time) => this.tick(time))
	}

	/** Something happened: the map is drawn until it had time to settle. */
	wake() {
		this.until = performance.now() + SETTLE_MS
	}

	/** Pictures per second since the last time, not counting pauses. Undefined if there were too few to tell. */
	takeSpeed(): number | undefined {
		const speed =
			this.busyFrames > 20 || this.busyTime > 1500 ? (this.busyFrames / this.busyTime) * 1000 : undefined
		this.busyFrames = this.busyTime = 0
		return speed
	}

	/** Every how many pictures of the screen the map is drawn, so that they come evenly. */
	get every(): number {
		const screen = 1000 / this.screen
		// phones get warm, and without a measurement it is better to be careful
		const wanted = this.gpu === undefined || PHONE ? SMOOTH : Math.max(SMOOTH, (SHARE * 1000) / this.gpu)
		return Math.max(1, Math.floor(screen / wanted + 0.1))
	}

	private tick(time: number) {
		if (this.failed || this.viewer.isDestroyed()) return
		requestAnimationFrame((next) => this.tick(next))
		if (!this.drew) this.measureScreen(time - this.lastCall)
		this.drew = false
		this.lastCall = time
		const now = performance.now()
		if (this.moved() || this.activity.busy()) this.wake()
		if (now > this.until) {
			this.since = now
			if (now - this.lastDrawn < (this.activity.drifts() ? DRIFT_MS : IDLE_MS)) return
			// half a picture of the screen early or late is still the same one
		} else if (time - this.lastTick < (this.every - 0.5) * this.screen) return
		this.lastTick = time
		const since = now - this.lastDrawn
		if (since < PAUSE_MS) {
			this.busyTime += since
			this.busyFrames++
		} else this.since = now
		this.lastDrawn = now
		this.drew = true
		this.frames++
		this.viewer.resize()
		this.viewer.render()
	}

	/** Goes by the times after which nothing was drawn, because a slow picture would look like a slow screen. */
	private measureScreen(gap: number) {
		if (gap > 0 && gap < 100) this.gaps.push(gap)
		if (this.gaps.length < 60) return
		this.screen = this.gaps.sort((a, b) => a - b)[15]
		this.gaps.length = 0
	}

	private moved(): boolean {
		const { scene, camera } = this.viewer
		const { at } = this
		const same =
			Cartesian3.equals(camera.positionWC, at.position) &&
			Cartesian3.equals(camera.directionWC, at.direction) &&
			Cartesian3.equals(camera.upWC, at.up)
		Cartesian3.clone(camera.positionWC, at.position)
		Cartesian3.clone(camera.directionWC, at.direction)
		Cartesian3.clone(camera.upWC, at.up)
		return !same || (scene as unknown as { tweens: { length: number } }).tweens.length > 0
	}

	private timeGpu() {
		const { scene } = this.viewer
		const gl = (scene as unknown as { context: { _gl: WebGL2RenderingContext } }).context._gl
		const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2')
		if (!timer) return
		let query: WebGLQuery | null = null
		let running = false
		scene.preUpdate.addEventListener(() => {
			if (query) {
				if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) return
				const took = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6
				if (!gl.getParameter(timer.GPU_DISJOINT_EXT) && took > 0)
					this.gpu = this.gpu === undefined ? took : this.gpu * 0.7 + took * 0.3
				gl.deleteQuery(query)
				query = null
			}
			if (this.frames % TIMED || performance.now() - this.since < WARM_MS) return
			query = gl.createQuery()
			if (!query) return
			gl.beginQuery(timer.TIME_ELAPSED_EXT, query)
			running = true
		})
		scene.postRender.addEventListener(() => {
			if (running) gl.endQuery(timer.TIME_ELAPSED_EXT)
			running = false
		})
	}
}
