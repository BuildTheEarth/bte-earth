import {
	BoundingSphere,
	Cartesian3,
	Cartographic,
	Intersect,
	Math as CesiumMath,
	Matrix4,
	type PerspectiveFrustum,
	type Viewer,
} from 'cesium'
import { tilingScheme } from './terrain'
import { iconPixels } from './icons'
import type { Warp } from './warps'
import type { MinecraftWorld } from './world'

/** A name at one place along its street, or of a town. */
interface Label {
	text: string
	/** The whole name. */
	name: string
	/** Road number on a badge, instead of a name along the street. */
	number: boolean
	/** For a town, park and so on instead of a street: its look. */
	town?: Town
	warp?: Warp
	/** There was only room for the icon. */
	compact?: boolean
	/** How much there is of the text next to the icon. */
	words: number
	kind: number
	/** Which names give way: the higher ones. */
	order: number
	/** Longitude and latitude in radians. */
	line: [number, number][]
	/** Which stretch of the line the middle is on, and how far along that. */
	at: number
	part: number
	/** Metres of street on the shorter side of the middle, doubled. */
	room: number
	middle: Cartographic
	/** Earth-centred points, at the height that was last found. */
	points?: Cartesian3[]
	spot: Cartesian3
	measured: number
	letters: string[]
	widths: number[]
	width: number
	size: number
	strength: number
	wanted: boolean
}
interface Square {
	labels?: Label[]
	retry: number
}
interface Source {
	on: boolean
	squares: Map<string, Square>
	near: Set<Square>
	minLevel: number
	maxHeight: number
}
type Kind = 'names' | 'places' | 'spots'
/** @property from, to height of the camera above the ground between which it shows, in metres */
interface Town {
	size: number
	weight: number
	color: string
	order: number
	from: number
	to: number
	space: number
	italic?: boolean
	icon?: SpotIcon
}
/** A small sign in the style of the other icons: 7 by 7 pixels. */
interface SpotIcon {
	color: string
	pixels: string[]
}

/** Countries, regions, cities, towns, villages, suburbs, hamlets, neighbourhoods: the same order as PLACES in apps/api/src/roads.ts. */
const TOWNS: Town[] = [
	{ size: 17, weight: 700, color: '#ffffff', order: -100, from: 250_000, to: Infinity, space: 26 },
	{ size: 13, weight: 500, color: '#d9e2f0', order: -50, from: 80_000, to: 900_000, space: 30 },
	{ size: 17, weight: 600, color: '#ffffff', order: -66, from: 1500, to: 4_000_000, space: 26 },
	{ size: 15, weight: 600, color: '#ffffff', order: -45, from: 900, to: 160_000, space: 26 },
	{ size: 13.5, weight: 500, color: '#ffffff', order: -40, from: 500, to: 35_000, space: 24 },
	{ size: 13, weight: 500, color: '#e6ecf5', order: -35, from: 600, to: 18_000, space: 24 },
	{ size: 12, weight: 500, color: '#e6ecf5', order: -30, from: 250, to: 8000, space: 22 },
	{ size: 12, weight: 500, color: '#e6ecf5', order: -25, from: 250, to: 4000, space: 22 },
]
/** Water, parks, airports, stations, metro stations, sights, hospitals and universities, mountains: the same order as in packSpots in apps/api/src/roads.ts. */
const SPOTS: Town[] = [
	{ size: 13, weight: 500, color: '#a9ceff', order: -48, from: 0, to: 9_000_000, space: 22, italic: true },
	{
		size: 12,
		weight: 500,
		color: '#b9f0a8',
		order: -22,
		from: 0,
		to: 60_000,
		space: 20,
		icon: {
			color: '#3f9b35',
			pixels: ['...#...', '..###..', '.#####.', '..###..', '.#####.', '#######', '...#...'],
		},
	},
	{
		size: 12.5,
		weight: 500,
		color: '#cfe0ff',
		order: -38,
		from: 0,
		to: 120_000,
		space: 22,
		icon: {
			color: '#3f76e4',
			pixels: ['...#...', '...#...', '..###..', '#######', '...#...', '..###..', '.......'],
		},
	},
	{
		size: 12,
		weight: 500,
		color: '#cfe0ff',
		order: -24,
		from: 0,
		to: 9000,
		space: 20,
		icon: {
			color: '#3f76e4',
			pixels: ['.#####.', '.#...#.', '.#...#.', '.#####.', '.#.#.#.', '.#####.', '#.....#'],
		},
	},
	{
		size: 11.5,
		weight: 500,
		color: '#cfe0ff',
		order: -4,
		from: 0,
		to: 2200,
		space: 20,
		icon: {
			color: '#3f76e4',
			pixels: ['.......', '#.....#', '##...##', '#.#.#.#', '#..#..#', '#.....#', '.......'],
		},
	},
	{
		size: 12,
		weight: 500,
		color: '#ffe0b0',
		order: -18,
		from: 0,
		to: 3500,
		space: 20,
		icon: {
			color: '#c9701a',
			pixels: ['...#...', '.#####.', '#######', '.#.#.#.', '.#.#.#.', '.#.#.#.', '#######'],
		},
	},
	{
		size: 12,
		weight: 500,
		color: '#ffd0d6',
		order: -12,
		from: 0,
		to: 3500,
		space: 20,
		icon: {
			color: '#c8404f',
			pixels: ['..###..', '..###..', '#######', '#######', '#######', '..###..', '..###..'],
		},
	},
	{
		size: 11.5,
		weight: 500,
		color: '#efe3d2',
		order: -20,
		from: 0,
		to: 25_000,
		space: 20,
		icon: {
			color: '#7a6248',
			pixels: ['.......', '...#...', '..###..', '..###..', '.#####.', '#######', '.......'],
		},
	},
]
/** Warps with a name or at least a sign, after cities and towns, but before everything else. */
const WARP: Town = { size: 13, weight: 600, color: '#ecd9ff', order: -43, from: 0, to: 150_000, space: 22 }
/** Where there is no room for the sign, or from higher up, a warp is a dot. It leaves between these heights. */
const DOTS_TO = [500_000, 900_000]
const WARP_SIGN = iconPixels('warps')
const MOST_SIGNS = 30
/** From how many metres away the streets of each kind have names, the same order as KINDS in apps/api/src/roads.ts. Every kind also needs the room for it. */
const STREETS_WITHIN = [60_000, 30_000, 12_000, 6000, 3500, 1600, 500, 350]
/** The same for road numbers. */
const NUMBERS_WITHIN = [500_000, 120_000, 30_000, 12_000]
/** Icons are this wide on a dark-edged square, and their text starts this far below their middle. */
const ICON = 18
const BELOW = 18
const WARP_ICON = 24
const WARP_BELOW = 22
/** Where the letters of a label go on the screen. */
type Placed = { x: number; y: number; turn: number }[]

const FONT = '"Rubik Variable", Rubik, system-ui, sans-serif'
const UNITS = 4096
const MAX_LEVEL = 14
const KEEP = 160
const MOST = 60
const CHOOSE_MS = 200
const AT_ONCE = 6
const FADE_MS = 200
/** In these the letters of a word join or stack, so that it must be drawn in one piece. */
const JOINED = /[\u0590-\u08ff\u0900-\u109f\u1780-\u17ff\ufb1d-\ufdff\ufe70-\ufeff]/
const EARTH = 40_075_017

/** Two languages take twice the room: "Rue Neuve - Nieuwstraat" and "Mar Tirreno / Mer Tyrrhénienne" get the first. */
const oneName = (text: string) => {
	const one = text.split(/ [-/–] /)[0].trim()
	return one.length > 3 ? one : text
}

/** Writes street names along the streets and the names of towns, over the map. They are always upright, never overlap, and leave when there is no room. */
export class MapNames {
	/** By the name of the address they come from. */
	private readonly sources: Record<Kind, Source> = {
		names: { on: false, squares: new Map(), near: new Set(), minLevel: 6, maxHeight: 700_000 },
		places: { on: false, squares: new Map(), near: new Set(), minLevel: 2, maxHeight: Infinity },
		spots: { on: false, squares: new Map(), near: new Set(), minLevel: 2, maxHeight: 9_000_000 },
	}
	private readonly canvas = document.createElement('canvas')
	private readonly g = this.canvas.getContext('2d')!
	private shown = new Set<Label>()
	private chosen = 0
	private searched?: { position: Cartesian3; direction: Cartesian3 }
	/** Height of the ground where it was last measured, for a first guess elsewhere. */
	private usual = 0
	private last = 0
	private readonly seen = new Matrix4()
	private readonly toScreen = new Matrix4()
	private blank = true
	private warps: Label[] = []
	/** The warp whose card is open. */
	private selected?: Label
	private marked?: { lon: number; lat: number }
	/** The dots on the screen, by the position of the camera. */
	private dots: { label: Label; x: number; y: number }[] = []
	private loading = 0
	private missing = 0
	private wide = 0
	private high = 0

	constructor(
		private readonly viewer: Viewer,
		private readonly world: MinecraftWorld,
	) {
		this.canvas.id = 'names'
		this.canvas.setAttribute('aria-hidden', 'true')
		document.querySelector('#globe')!.after(this.canvas)
		viewer.scene.postRender.addEventListener(() => this.draw())
	}

	private get enabled() {
		return this.warps.length > 0 || Object.values(this.sources).some((s) => s.on)
	}

	show(what: Kind, on: boolean) {
		const source = this.sources[what]
		if (source.on === on) return
		source.on = on
		if (!on) source.near = new Set()
		this.searched = undefined
		this.chosen = 0
	}

	showWarps(warps: Warp[]) {
		this.warps = warps.map((warp) => {
			const label = this.townLabel(warp.name, WARP, 0, 0, [
				CesiumMath.toRadians(warp.lon),
				CesiumMath.toRadians(warp.lat),
			])
			Cartesian3.fromDegrees(warp.lon, warp.lat, warp.height + 1, undefined, label.spot)
			return Object.assign(label, { warp, measured: Infinity }) // it knows its height
		})
		this.select(this.marked)
		this.dots = []
		this.chosen = 0
	}

	/** Whether a warp is marked right now. */
	get marks(): boolean {
		return !!this.selected
	}

	/** Marks the warp at a place, or none. */
	select(place?: { lon: number; lat: number }) {
		this.marked = place
		const label = place && this.warps.find((l) => l.warp!.lon === place.lon && l.warp!.lat === place.lat)
		if (label === this.selected) return
		this.selected = label
		this.chosen = 0
	}

	waiting(): number {
		return this.enabled ? Math.max(this.loading, this.missing) : 0
	}

	/** The names on the screen, for the checks. */
	visible(): string[] {
		return [...this.shown].filter((l) => l.wanted).map((l) => l.text)
	}

	/**
	 * The town, park, warp and so on whose name is at this point of the screen. `area` is true for what can have an outline.
	 * @param reach how many pixels a dot may be away
	 */
	at(
		x: number,
		y: number,
		reach: number,
	): { name: string; lon: number; lat: number; area: boolean; size: number; warp?: Warp } | undefined {
		for (const l of this.shown) {
			if (!l.town || !l.wanted) continue
			const [p] = this.place(l) ?? []
			if (
				!p ||
				Math.abs(x - p.x) > Math.max(l.compact ? 0 : l.width / 2, 12) + 4 ||
				y > p.y + l.size * (l.compact ? -0.3 : 0.7) ||
				y < p.y - (l.warp ? 38 : l.town.icon ? BELOW + ICON / 2 + 2 : l.size * 0.7)
			)
				continue
			const spot = SPOTS.includes(l.town)
			const [lon, lat] = l.line[0]
			return {
				name: l.name,
				lon: CesiumMath.toDegrees(lon),
				lat: CesiumMath.toDegrees(lat),
				area: !spot && !l.warp,
				warp: l.warp,
				size: spot ? 300 : [1_000_000, 200_000, 15_000, 10_000, 4000, 3000, 1500, 1500][l.kind],
			}
		}
		let best: { label: Label; x: number; y: number } | undefined
		const away = (d: { x: number; y: number }) => Math.hypot(d.x - x, d.y - y)
		for (const d of this.dots) if (away(d) < (best ? away(best) : reach)) best = d
		const warp = best?.label.warp
		return warp && { name: warp.name, lon: warp.lon, lat: warp.lat, area: false, size: 150, warp }
	}

	// ---------------------------------------------------------------- loading

	/** Finds the map tiles in view: small ones nearby, with all streets, and larger ones with only the main roads. */
	private search() {
		const {
			positionWC,
			positionCartographic: { longitude, latitude, height },
		} = this.viewer.camera
		const now = performance.now()
		const missing: { what: Kind; square: Square; at: [number, number, number]; distance: number }[] = []
		const { camera } = this.viewer
		const view = camera.frustum.computeCullingVolume(camera.positionWC, camera.directionWC, camera.upWC)
		const horizon = Math.min(
			Math.max(400_000, height * 1.6),
			Math.sqrt(Math.max(0, height) * (2 * 6_371_000 + height)) + 5000,
		)
		const visit = (what: Kind, source: Source, z: number, x: number, y: number) => {
			const r = tilingScheme.tileXYToRectangle(x, y, z)
			const size = (EARTH / 2 ** z) * Math.cos((r.north + r.south) / 2)
			const half = (r.east - r.west) / 2
			const center = r.west + half
			const lon = center + CesiumMath.clamp(CesiumMath.negativePiToPi(longitude - center), -half, half)
			const distance = Cartesian3.distance(
				Cartesian3.fromRadians(lon, CesiumMath.clamp(latitude, r.south, r.north)),
				positionWC,
			)
			if (
				distance > horizon ||
				(z > 5 &&
					view.computeVisibility(
						new BoundingSphere(Cartesian3.fromRadians(center, (r.north + r.south) / 2), size + 500),
					) === Intersect.OUTSIDE)
			)
				return
			if (z < source.minLevel || (z < MAX_LEVEL && distance < size * 0.7)) {
				for (let i = 0; i < 4; i++) visit(what, source, z + 1, x * 2 + (i & 1), y * 2 + (i >> 1))
				return
			}
			const key = `${z}/${x}/${y}`
			const { squares, near } = source
			const square = squares.get(key) ?? { retry: 0 }
			squares.delete(key)
			squares.set(key, square) // the most recently used last
			near.add(square)
			if (square.labels) return
			if (now > square.retry) missing.push({ what, square, at: [z, x, y], distance })
			// meanwhile, what is known from further away
			for (let up = 1; up <= z; up++) {
				const above = squares.get(`${z - up}/${x >> up}/${y >> up}`)
				if (!above?.labels) continue
				near.add(above)
				break
			}
		}
		for (const what of ['places', 'names', 'spots'] as const) {
			const source = this.sources[what]
			source.near = new Set()
			if (source.on && height < source.maxHeight) visit(what, source, 0, 0, 0)
			for (const key of source.squares.keys()) {
				if (source.squares.size <= Math.max(KEEP, source.near.size)) break
				source.squares.delete(key)
			}
		}
		// a few at a time, so that the ground does not have to wait
		this.missing = missing.length
		for (const { what, square, at } of missing
			.sort((a, b) => a.distance - b.distance)
			.slice(0, Math.max(0, AT_ONCE - this.loading)))
			void this.load(what, square, ...at)
	}

	private async load(what: Kind, square: Square, z: number, x: number, y: number) {
		square.retry = Infinity
		this.loading++
		try {
			const r = await fetch(`/api/${what}/${z}/${x}/${y}`)
			if (!r.ok) throw new Error(`Map ${what} ${z}/${x}/${y}: ${r.status}`)
			const n = 2 ** z
			const labels: Label[] = []
			const at = (u: number, v: number): [number, number] => [
				((x + u / UNITS) / n) * 2 * Math.PI - Math.PI,
				Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + v / UNITS)) / n))),
			]
			if (what !== 'names')
				for (const [text, kind, rank, u, v] of (await r.json()) as [string, number, number, number, number][])
					labels.push(
						this.townLabel(text, what === 'places' ? TOWNS[kind] : SPOTS[kind], kind, rank, at(u, v)),
					)
			else
				for (const [text, kind, number, ...steps] of (await r.json()) as [
					string,
					number,
					number,
					...number[],
				][]) {
					const line: [number, number][] = []
					for (let i = 0, u = 0, v = 0; i < steps.length; i += 2) {
						u += steps[i]
						v += steps[i + 1]
						line.push(at(u, v))
					}
					this.along(number ? text : oneName(text), text, kind, !!number, line, labels, EARTH / n)
				}
			square.labels = labels
			this.chosen = 0
		} catch (error) {
			console.error(error)
			square.retry = performance.now() + 5000
		} finally {
			this.loading--
			this.searched = undefined // the next ones
		}
	}

	private townLabel(name: string, town: Town, kind: number, rank: number, at: [number, number]): Label {
		const text = oneName(name)
		this.g.font = `${town.italic ? 'italic ' : ''}${town.weight} ${town.size}px ${FONT}`
		const width = this.g.measureText(text).width
		return {
			text,
			name,
			number: false,
			town,
			kind,
			order: town.order + rank,
			line: [at],
			at: 0,
			part: 0,
			room: 0,
			middle: new Cartographic(...at),
			spot: new Cartesian3(),
			measured: 0,
			letters: [text],
			widths: [width],
			width,
			size: town.size,
			strength: 0,
			words: 1,
			wanted: false,
		}
	}

	/** Puts a label in the middle of a line, or several on a long one. */
	private along(
		text: string,
		name: string,
		kind: number,
		number: boolean,
		line: [number, number][],
		out: Label[],
		square: number,
	) {
		const stretch = Math.cos(line[0][1])
		const lengths = line
			.slice(1)
			.map((p, i) => Math.hypot((p[0] - line[i][0]) * stretch, p[1] - line[i][1]) * 6_371_000)
		const total = lengths.reduce((a, b) => a + b, 0)
		const count = Math.max(1, Math.round(total / (number ? square * stretch * 0.6 : 600)))
		const size = kind <= 2 ? 13 : kind <= 4 ? 12.5 : 11.5
		const letters = number || JOINED.test(text) ? [text] : Array.from(text.normalize('NFC'))
		this.g.font = `500 ${size}px ${FONT}`
		// measured in growing pieces, so that the space between two letters is right
		const widths = letters
			.map((_, i) => this.g.measureText(letters.slice(0, i + 1).join('')).width)
			.map((w, i, all) => w - (i ? all[i - 1] : 0))
		const width = widths.reduce((a, b) => a + b, 0)
		for (let k = 0; k < count; k++) {
			const middle = (total * (k + 0.5)) / count
			let at = 0
			let before = 0
			while (at < lengths.length - 1 && before + lengths[at] < middle) before += lengths[at++]
			const part = lengths[at] ? (middle - before) / lengths[at] : 0
			const [a, b] = [line[at], line[at + 1]]
			out.push({
				text,
				name,
				number,
				kind,
				order: kind * 3 + (number ? 1 : 0),
				line,
				at,
				part,
				room: 2 * Math.min(middle, total - middle),
				middle: new Cartographic(a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part),
				spot: new Cartesian3(),
				measured: 0,
				letters,
				widths,
				width,
				size,
				strength: 0,
				words: 1,
				wanted: false,
			})
		}
	}

	// ---------------------------------------------------------------- placing

	/** @return x and y on the screen and the distance; undefined behind the camera */
	private project(p: Cartesian3): [number, number, number] | undefined {
		const m = this.toScreen as unknown as number[]
		const w = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15]
		if (w < 1) return undefined
		return [
			(0.5 + (m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12]) / w / 2) * this.wide,
			(0.5 - (m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13]) / w / 2) * this.high,
			w,
		]
	}

	/** Puts the label on the ground. @return false while that is not loaded */
	private measure(label: Label, now: number, far: boolean): boolean {
		// from high above, sea level is close enough, and much quicker
		const height = far ? 0 : (this.world.getHeight(label.middle) ?? this.viewer.scene.globe.getHeight(label.middle))
		if (height === undefined) return false
		if (!far) {
			label.measured = now
			this.usual = height
		}
		label.points =
			label.number || label.town
				? []
				: label.line.map(([lon, lat]) => Cartesian3.fromRadians(lon, lat, height + 0.5))
		Cartesian3.fromRadians(label.middle.longitude, label.middle.latitude, height + 0.5, undefined, label.spot)
		return true
	}

	private place(label: Label): Placed | undefined {
		const middle = this.project(label.spot)
		if (!middle) return undefined
		if (label.number || label.town)
			return [{ x: middle[0], y: middle[1] + (label.warp ? WARP_BELOW : label.town?.icon ? BELOW : 0), turn: 0 }]
		// the street on the screen, from the middle in both directions, as far as it is needed
		const need = label.width / 2 + 2
		const sides = [-1, 1].map((direction) => {
			const out: [number, number][] = [[middle[0], middle[1]]]
			let length = 0
			for (
				let i = direction < 0 ? label.at : label.at + 1;
				i >= 0 && i < label.points!.length && length < need;
				i += direction
			) {
				const p = this.project(label.points![i])
				const last = out[out.length - 1]
				if (!p) return undefined
				const step = Math.hypot(p[0] - last[0], p[1] - last[1])
				if (step < 0.01) continue
				length += step
				out.push([p[0], p[1]])
			}
			return length < need ? undefined : out
		})
		if (!sides[0] || !sides[1]) return undefined
		let path = [...sides[0].reverse(), ...sides[1].slice(1)]
		const start = -need + 2
		const lengths = (q: [number, number][]) => q.slice(1).map((p, i) => Math.hypot(p[0] - q[i][0], p[1] - q[i][1]))
		let before = sides[0].length - 1
		// from left to right, so that nothing is upside down
		const point = (d: number): [number, number] => {
			let i = 0
			while (i < parts.length - 1 && d > parts[i]) d -= parts[i++]
			const t = d / parts[i]
			return [path[i][0] + (path[i + 1][0] - path[i][0]) * t, path[i][1] + (path[i + 1][1] - path[i][1]) * t]
		}
		let parts = lengths(path)
		let offset = parts.slice(0, before).reduce((a, b) => a + b, 0)
		const [a, b] = [point(offset + start), point(offset - start)]
		if (b[0] < a[0]) {
			path = path.reverse()
			before = path.length - 1 - before
			parts = parts.reverse()
			offset = parts.slice(0, before).reduce((x, y) => x + y, 0)
		}
		const out: Placed = []
		let d = offset + start
		let turnBefore: number | undefined
		for (const width of label.widths) {
			const w = Math.max(width, 6)
			const [p, q] = [point(d + width / 2 - w / 2), point(d + width / 2 + w / 2)]
			const turn = Math.atan2(q[1] - p[1], q[0] - p[0])
			if (turnBefore !== undefined && Math.abs(CesiumMath.negativePiToPi(turn - turnBefore)) > 0.5)
				return undefined // too sharp a bend to read
			turnBefore = turn
			out.push({ x: (p[0] + q[0]) / 2, y: (p[1] + q[1]) / 2, turn })
			d += width
		}
		return out
	}

	/** Decides which names there is room for: big roads first, and those that are there already before others. */
	private choose(now: number) {
		const { camera } = this.viewer
		const focal = this.high / 2 / Math.tan((camera.frustum as PerspectiveFrustum).fovy! / 2)
		const candidates: { label: Label; order: number }[] = []
		const eye = camera.positionWC
		let late = false
		const far = camera.positionCartographic.height > 100_000
		const above = camera.positionCartographic.height - (far ? 0 : this.usual)
		for (const labels of [
			this.warps,
			...Object.values(this.sources).flatMap(({ near }) => [...near].map((square) => square.labels ?? [])),
		])
			for (const label of labels) {
				if (label.town && label !== this.selected && (above < label.town.from || above > label.town.to))
					continue
				// roughly first: most are off the screen or on a street that is too short
				if (!label.measured)
					Cartesian3.fromRadians(
						label.middle.longitude,
						label.middle.latitude,
						this.usual,
						undefined,
						label.spot,
					)
				const p = this.project(label.spot)
				if (
					!p ||
					p[0] < 0 ||
					p[1] < 0 ||
					p[0] > this.wide ||
					p[1] > this.high ||
					(!label.number && !label.town && (label.room * focal) / p[2] < label.width)
				)
					continue
				// in a tilted view, what is far away stands close together
				if (
					label !== this.selected &&
					p[2] >
						(label.town
							? label.town.to * 1.7
							: (label.number ? NUMBERS_WITHIN : STREETS_WITHIN)[label.kind])
				)
					continue
				// on the other side of the planet, or so close to its edge that the name would float beside it
				const toEye = Cartesian3.subtract(eye, label.spot, new Cartesian3())
				if (
					Cartesian3.dot(label.spot, toEye) <
					(far ? 0.2 : 0) * Cartesian3.magnitude(label.spot) * Cartesian3.magnitude(toEye)
				)
					continue
				candidates.push({
					label,
					order:
						(label === this.selected ? -1000 : label.order) -
						(label.wanted ? 4 : 0) +
						(p[2] / Math.max(500, camera.positionCartographic.height)) * 0.5,
				})
			}
		candidates.sort((a, b) => a.order - b.order)
		const wanted = new Set<Label>()
		const CELL = 64
		const taken = new Map<number, [number, number, number][]>()
		const same = new Map<string, [number, number][]>()
		let signs = 0
		for (const { label } of candidates) {
			if (wanted.size >= MOST) break
			if (label.warp && signs >= MOST_SIGNS) continue
			// the ground can change while it loads
			if (!label.measured || (label.wanted && now - label.measured > 3000)) {
				if (!far && performance.now() - now > 6)
					late = true // the others next time
				else if (!this.measure(label, now, far) && !label.measured) continue
				if (late && !label.measured) continue
			}
			const letters = this.place(label)
			if (!letters) continue
			const m = letters[letters.length >> 1]
			const key = label.warp ? `/${label.name}` : label.name
			const others = same.get(key) ?? []
			if (others.some((o) => Math.hypot(o[0] - m.x, o[1] - m.y) < (label.number ? 320 : label.town ? 200 : 380)))
				continue
			// circles along the text
			const circles: [number, number, number][] =
				label.letters.length === 1
					? Array.from(
							{ length: Math.ceil(label.width / 12) + 1 },
							(_, i, n = Math.ceil(label.width / 12)) => [
								m.x + Math.cos(m.turn) * label.width * (i / n - 0.5),
								m.y + Math.sin(m.turn) * label.width * (i / n - 0.5),
								label.number ? 34 : (label.town?.space ?? 11),
							],
						)
					: letters.map((l) => [l.x, l.y, 16])
			if (label.town?.icon) circles.push([m.x, m.y - BELOW, 16])
			const sign: [number, number, number] = [m.x, m.y - WARP_BELOW, 17]
			if (label.warp) circles.push(sign)
			const cells = (c: [number, number, number]) =>
				[-1, 0, 1].flatMap((i) =>
					[-1, 0, 1].map((k) => (Math.floor(c[0] / CELL) + i) * 1000 + Math.floor(c[1] / CELL) + k),
				)
			const full = (c: [number, number, number]) =>
				c[0] < 4 ||
				c[1] < 4 ||
				c[0] > this.wide - 4 ||
				c[1] > this.high - 4 ||
				cells(c).some((k) => taken.get(k)?.some((o) => Math.hypot(o[0] - c[0], o[1] - c[1]) < o[2] + c[2]))
			const compact = circles.some(full)
			if (compact && (!label.warp || full(sign))) continue
			if (label.warp) {
				label.compact = compact
				signs++
			}
			for (const c of compact ? [sign] : circles) {
				const k = Math.floor(c[0] / CELL) * 1000 + Math.floor(c[1] / CELL)
				taken.set(k, [...(taken.get(k) ?? []), c])
			}
			same.set(key, [...others, [m.x, m.y]])
			wanted.add(label)
		}
		if (late) this.chosen = now - 900
		for (const l of this.shown) l.wanted = wanted.has(l)
		for (const l of wanted) {
			l.wanted = true
			// the same name from another map tile goes on where the old one was, without a blink
			if (!this.shown.has(l))
				for (const old of this.shown)
					if (old.name === l.name && !old.wanted) {
						const [p, q] = [this.project(old.spot), this.project(l.spot)]
						if (!p || !q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 40) continue
						l.strength = old.strength
						this.shown.delete(old)
						break
					}
			this.shown.add(l)
		}
	}

	// ---------------------------------------------------------------- drawing

	private draw() {
		const { canvas, g } = this
		const { scene, camera } = this.viewer
		const now = performance.now()
		const step = (now - this.last) / FADE_MS
		this.last = now
		if (!this.enabled && !this.shown.size) {
			if (!this.blank) g.clearRect(0, 0, canvas.width, canvas.height)
			this.blank = true
			return
		}
		const ratio = Math.min(2, devicePixelRatio)
		const wide = scene.canvas.clientWidth
		const high = scene.canvas.clientHeight
		const resized = canvas.width !== Math.round(wide * ratio) || canvas.height !== Math.round(high * ratio)
		if (resized) {
			canvas.width = Math.round(wide * ratio)
			canvas.height = Math.round(high * ratio)
		}
		;[this.wide, this.high] = [wide, high]
		Matrix4.multiply(camera.frustum.projectionMatrix, camera.viewMatrix, this.toScreen)
		const moved = !Matrix4.equals(this.toScreen, this.seen)
		Matrix4.clone(this.toScreen, this.seen)
		if (
			this.enabled &&
			(!this.searched ||
				Cartesian3.distance(this.searched.position, camera.positionWC) >
					Math.max(50, camera.positionCartographic.height * 0.05) ||
				Cartesian3.dot(this.searched.direction, camera.directionWC) < 0.998)
		) {
			this.searched = { position: camera.positionWC.clone(), direction: camera.directionWC.clone() }
			this.search()
		}
		let changed = moved || resized
		if (moved || resized || !this.chosen) this.findDots()
		if (!this.enabled) for (const l of this.shown) l.wanted = false
		else if (now - this.chosen > (moved ? CHOOSE_MS : 1000) || !this.chosen) {
			this.chosen = now
			this.choose(now)
			changed = true
		}
		for (const l of this.shown) {
			const goal = l.wanted ? 1 : 0
			const words = l.compact ? 0 : 1
			if (l.words !== words) {
				l.words = l.strength ? CesiumMath.clamp(l.words + (words ? step : -step), 0, 1) : words
				changed = true
			}
			if (l.strength === goal && goal) continue
			l.strength = CesiumMath.clamp(l.strength + (goal ? step : -step), 0, 1)
			changed = true
			if (!l.strength && !goal) this.shown.delete(l)
		}
		if (!changed) return
		g.setTransform(1, 0, 0, 1, 0, 0)
		g.clearRect(0, 0, canvas.width, canvas.height)
		this.blank = false
		g.textAlign = 'center'
		g.textBaseline = 'middle'
		g.lineJoin = 'round'
		this.drawDots(ratio)
		for (const l of this.shown) {
			const letters = this.place(l)
			if (!letters) continue
			g.globalAlpha = l.strength
			g.font = `${l.town?.italic ? 'italic ' : ''}${l.town?.weight ?? 500} ${l.number ? 11 : l.size}px ${FONT}`
			if (l.number) {
				const [{ x, y }] = letters
				const w = Math.round((l.width * 11) / l.size) + 10
				g.setTransform(ratio, 0, 0, ratio, Math.round(x * ratio), Math.round(y * ratio))
				g.fillStyle = 'rgba(20, 30, 45, 0.55)'
				g.fillRect(-w / 2 - 1, -8, w + 2, 16)
				g.fillStyle = '#ffffff'
				g.fillRect(-w / 2, -7, w, 14)
				g.fillStyle = '#3a4658'
				g.fillText(l.text, 0, 0.5)
				continue
			}
			if (l.town?.icon) {
				// on whole pixels, so that it stays sharp
				const { color, pixels } = l.town.icon
				const [{ x, y }] = letters
				const p = Math.max(1, Math.round(1.7 * ratio))
				const side = Math.round(ICON * ratio)
				g.setTransform(1, 0, 0, 1, Math.round(x * ratio - side / 2), Math.round((y - BELOW) * ratio - side / 2))
				g.fillStyle = '#ffffff'
				g.fillRect(-ratio, 0, side + 2 * ratio, side)
				g.fillRect(0, -ratio, side, side + 2 * ratio)
				g.fillStyle = color
				g.fillRect(0, 0, side, side)
				g.fillStyle = '#ffffff'
				const from = Math.round((side - 7 * p) / 2)
				pixels.forEach((row, v) =>
					[...row].forEach((c, u) => c === '#' && g.fillRect(from + u * p, from + v * p, p, p)),
				)
			}
			if (l.warp) {
				this.drawSign(letters[0].x * ratio, (letters[0].y - WARP_BELOW) * ratio, ratio, l === this.selected)
				g.globalAlpha = l.strength * l.words
			}
			// names of places are light on a dark edge, those of streets lie dark on the white street
			g.lineWidth = 3
			g.strokeStyle = l.town ? 'rgba(14, 22, 38, 0.8)' : 'rgba(255, 255, 255, 0.85)'
			g.fillStyle = l.town?.color ?? '#3a4658'
			for (const halo of [true, false])
				letters.forEach(({ x, y, turn }, i) => {
					const c = Math.cos(turn) * ratio
					const s = Math.sin(turn) * ratio
					g.setTransform(c, s, -s, c, x * ratio, y * ratio)
					if (halo) g.strokeText(l.letters[i], 0, 0)
					else g.fillText(l.letters[i], 0, 0)
				})
		}
	}

	/** Where the dots of warps go: every one in view, so that none is missed. */
	private findDots() {
		this.dots = []
		if (!this.warps.length || this.viewer.camera.positionCartographic.height > DOTS_TO[1]) return
		const eye = this.viewer.camera.positionWC
		const toEye = new Cartesian3()
		for (const label of this.warps) {
			const p = this.project(label.spot)
			if (!p || p[0] < 0 || p[1] < 0 || p[0] > this.wide || p[1] > this.high || p[2] > DOTS_TO[1] * 1.7) continue
			if (Cartesian3.dot(label.spot, Cartesian3.subtract(eye, label.spot, toEye)) < 0) continue // behind the horizon
			this.dots.push({ label, x: p[0], y: p[1] })
		}
	}

	private drawDots(ratio: number) {
		const { g } = this
		const { height } = this.viewer.camera.positionCartographic
		// smaller from far away, where they stand close together
		const side = Math.round((height < 20_000 ? 8 : height < 150_000 ? 6 : 4) * ratio)
		const edge = Math.max(1, Math.round(ratio))
		g.setTransform(1, 0, 0, 1, 0, 0)
		g.globalAlpha = CesiumMath.clamp((DOTS_TO[1] - height) / (DOTS_TO[1] - DOTS_TO[0]), 0, 1)
		for (const [color, more] of [
			['#ffffff', edge],
			['#9a45f0', 0],
		] as const) {
			g.fillStyle = color
			for (const { x, y } of this.dots)
				g.fillRect(
					Math.round(x * ratio - side / 2) - more,
					Math.round(y * ratio - side / 2) - more,
					side + 2 * more,
					side + 2 * more,
				)
		}
	}

	/** A small portal with its middle at a point of the canvas. */
	private drawSign(x: number, y: number, ratio: number, selected: boolean) {
		const { g } = this
		const pixel = Math.max(1, Math.round((WARP_ICON / 12) * ratio))
		const edge = Math.round((selected ? 3 : 1.5) * ratio)
		const left = Math.min(...WARP_SIGN.map((p) => p.x))
		const wide = Math.max(...WARP_SIGN.map((p) => p.x)) + 1 - left
		const high = Math.max(...WARP_SIGN.map((p) => p.y)) + 1
		g.setTransform(1, 0, 0, 1, Math.round(x - (wide * pixel) / 2), Math.round(y - (high * pixel) / 2))
		g.fillStyle = selected ? '#ffc93c' : '#ffffff'
		g.fillRect(-edge, -edge, wide * pixel + 2 * edge, high * pixel + 2 * edge)
		for (const p of WARP_SIGN) {
			g.fillStyle = p.color
			g.fillRect((p.x - left) * pixel, p.y * pixel, pixel, pixel)
		}
	}
}
