import {
	ArcType,
	BoundingSphere,
	Cartesian3,
	Color,
	GeometryInstance,
	GroundPolylineGeometry,
	GroundPolylinePrimitive,
	Material,
	PolylineMaterialAppearance,
	Rectangle,
	type Camera,
	type Scene,
} from 'cesium'

/** The same as in apps/api/src/geocoder.ts. */
export interface Area {
	osm: string
	name: string
	detail: string
	type: string
	lon: number
	lat: number
	box: [number, number, number, number]
	rings: number[][]
}
/** What is known of an area before its outline is there. */
export interface AreaHint {
	osm?: string
	name?: string
	detail?: string
	lon: number
	lat: number
	size: number
}

const known = new Map<string, Promise<Area | null>>()

/** Looks up the outline of a country, region or town. */
export function findArea(hint: AreaHint): Promise<Area | null> {
	const address = hint.osm
		? `/api/area/${hint.osm}`
		: `/api/area?${new URLSearchParams({ name: hint.name ?? '', detail: hint.detail ?? '', lon: String(hint.lon), lat: String(hint.lat), size: String(Math.round(hint.size)) })}`
	let area = known.get(address)
	if (!area) {
		known.set(
			address,
			(area = fetch(address, { signal: AbortSignal.timeout(30_000) }).then(async (r) => {
				if (!r.ok) throw new Error(`Area: ${r.status}`)
				return (await r.json()).area as Area | null
			})),
		)
		area.catch(() => known.delete(address))
	}
	return area
}

/** The outline of the selected area, as a red dashed line on the ground. */
export class AreaOutline {
	shown?: Area
	private line?: GroundPolylinePrimitive
	private wanted?: Area

	constructor(private readonly scene: Scene) {}

	async show(area: Area | undefined) {
		this.wanted = area
		if (area === this.shown) return
		if (this.line) this.scene.groundPrimitives.remove(this.line)
		this.line = this.shown = undefined
		if (!area) return
		await GroundPolylinePrimitive.initializeTerrainHeights()
		if (this.wanted !== area) return
		this.shown = area
		const geometryInstances = area.rings.map(
			(ring) =>
				new GeometryInstance({
					geometry: new GroundPolylineGeometry({
						positions: Cartesian3.fromDegreesArray(ring),
						width: 4,
						arcType: ArcType.RHUMB,
					}),
				}),
		)
		this.line = this.scene.groundPrimitives.add(
			new GroundPolylinePrimitive({
				geometryInstances,
				appearance: new PolylineMaterialAppearance({
					material: Material.fromType('PolylineDash', {
						color: Color.fromCssColorString('#ff3b30'),
						gapColor: Color.WHITE.withAlpha(0.55),
						dashLength: 18,
					}),
				}),
			}),
		)
	}

	get ready(): boolean {
		return !!this.line?.ready
	}
}

/** Where the camera sees the whole area from above, beside a panel that covers these parts of the screen. */
export function above(
	camera: Camera,
	[west, south, east, north]: Area['box'],
	left: number,
	bottom: number,
): Cartesian3 {
	const wide = Math.max(east - west, 0.002)
	const high = Math.max(north - south, 0.002)
	const margin = 0.08
	// the covered part gets its share of the map too
	const box = Rectangle.fromDegrees(
		Math.max(-180, west - wide * (margin + left / (1 - left))),
		Math.max(-89, south - high * (margin + bottom / (1 - bottom))),
		Math.min(180, east + wide * margin),
		Math.min(89, north + high * margin),
	)
	const at = camera.getRectangleCameraCoordinates(box)
	const sphere = BoundingSphere.fromRectangle3D(box)
	// very large areas curve away
	return sphere.radius > 3_000_000 ? Cartesian3.multiplyByScalar(at, 1.15, at) : at
}
