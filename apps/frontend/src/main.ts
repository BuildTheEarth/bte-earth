import {
	Cartesian2,
	Cartesian3,
	Cartographic,
	Color,
	IntersectionTests,
	Math as CesiumMath,
	Plane,
	ScreenSpaceEventHandler,
	ScreenSpaceEventType,
	Viewer,
} from 'cesium'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import '@fontsource-variable/rubik'
import './style.css'
import { above, AreaOutline, findArea, type AreaHint } from './globe/area'
import { BordersLayer } from './layers/borders'
import { Clouds } from './globe/clouds'
import { seconds, setUpControls } from './ui/controls'
import { setUpCredits } from './ui/credits'
import { GeneratedTerrain } from './globe/generated'
import { icon, iconSvg } from './ui/icons'
import { LayerController, LAYERS, type Layer } from './layers/layers'
import { furthestNorth, keepOutOfGround, limitView } from './globe/limits'
import { LayerPanel, Messages, setUpLoadingBar } from './ui/panel'
import { PlaceCard } from './ui/place'
import { OnlineList } from './ui/online'
import { PlayersLayer } from './layers/players'
import { Pace } from './pace'
import { PHONE, Quality } from './quality'
import { MapNames } from './layers/names'
import { RoadsLayer } from './layers/roads'
import { setUpSearch } from './ui/search'
import { setUpExplore } from './ui/explore'
import { Ground, groundHeight } from './globe/terrain'
import { NO_WARPS, WarpsLayer, type Warp } from './layers/warps'
import { MinecraftWorld } from './world/world'

const FAR = 1_000_000 // from here on the planet is seen as a whole
const REFRESH_SECONDS = 15
const GROUND_REFRESH_MINUTES = 5

const viewer = new Viewer('globe', {
	baseLayer: false,
	animation: false,
	timeline: false,
	baseLayerPicker: false,
	geocoder: false,
	homeButton: false,
	sceneModePicker: false,
	navigationHelpButton: false,
	fullscreenButton: false,
	infoBox: false,
	selectionIndicator: false,
	creditContainer: document.createElement('div'), // credits.ts has them, in our own words
	msaaSamples: PHONE ? 1 : 4,
})
const { scene, camera } = viewer
scene.globe.baseColor = Color.fromCssColorString('#2f4f9e') // while the first pictures load
scene.globe.depthTestAgainstTerrain = true
scene.globe.showGroundAtmosphere = true
scene.screenSpaceCameraController.minimumZoomDistance = 3
// as sharp as the screen; Cesium would draw fewer pixels on most new screens
viewer.useBrowserRecommendedResolution = false

// --- view state in the URL: #lon,lat,height,heading,pitch/layer+layer/lat,lon of the selected place,id of the selected area ---
const [viewPart, layerPart, placePart] = location.hash.slice(1).split('/')
const saved = viewPart.split(',').map(Number)
const activeLayers = layerPart === undefined ? undefined : new Set(layerPart.split('+'))

/** The whole planet; on narrow screens from further away. */
const planet = () => {
	const height = 13_000_000 * Math.max(1, (0.75 * innerHeight) / innerWidth)
	return [10, Math.min(36, furthestNorth(height)), height, 0, -90]
}

function goTo(v: number[], duration: number) {
	const options = {
		destination: Cartesian3.fromDegrees(v[0], v[1], v[2]),
		orientation: { heading: CesiumMath.toRadians(v[3]), pitch: CesiumMath.toRadians(v[4]), roll: 0 },
	}
	if (seconds(duration) > 0) camera.flyTo({ ...options, duration })
	else camera.setView(options)
}

const layers: Layer[] = LAYERS.map((d) => new LayerController(viewer, d, activeLayers?.has(d.id) ?? d.defaultOn))
const world = new MinecraftWorld(scene)
const generated = new GeneratedTerrain(
	(style) => {
		world.setStyle(style)
		ground.setStyle(style)
	},
	activeLayers?.has('terrain') ?? false,
)
const names = new MapNames(viewer, world)
const roads = new RoadsLayer(viewer, world, () => ground.soft, names, activeLayers?.has('roads') ?? true)
const borders = new BordersLayer(
	viewer,
	names,
	!activeLayers || activeLayers.has('borders') || activeLayers.has('names'),
) // names were a layer of their own in older links
layers.push(roads, borders)
const players = new PlayersLayer(viewer, activeLayers?.has('players') ?? true)
const warps = new WarpsLayer(names, !activeLayers?.has(NO_WARPS), () => {
	// a shared link only has the place
	const place = card.place
	const warp = place && !place.name && !place.area && warps.at(place.lon, place.lat)
	if (warp) showWarp(warp)
})
const clouds = new Clouds(viewer)
layers.push(warps, players, generated)
const outline = new AreaOutline(scene)
const card = new PlaceCard(
	scene,
	world,
	() => {
		if (!card.place?.area) void outline.show(undefined)
		names.select(card.place?.command ? card.place : undefined)
		saveView()
	},
	() => names.marks,
)

function saveView() {
	const p = camera.positionCartographic
	const view = [
		CesiumMath.toDegrees(p.longitude).toFixed(6),
		CesiumMath.toDegrees(p.latitude).toFixed(6),
		p.height.toFixed(0),
		CesiumMath.toDegrees(camera.heading).toFixed(0),
		CesiumMath.toDegrees(camera.pitch).toFixed(0),
	]
	history.replaceState(
		null,
		'',
		`#${view.join(',')}/${layers.flatMap((l) => (l === warps ? (l.enabled ? [] : NO_WARPS) : l.enabled ? l.definition.id : [])).join('+')}${card.place ? `/${card.place.lat.toFixed(6)},${card.place.lon.toFixed(6)}${card.place.osm ? `,${card.place.osm}` : ''}` : ''}`,
	)
}

limitView(viewer, planet()[2] * 1.8)
keepOutOfGround(viewer, world)
goTo(saved.length === 5 && saved.every(Number.isFinite) ? saved : planet(), 0)

// a link pasted into the address bar of an open map
addEventListener('hashchange', () => location.reload())

// --- search and places ---
setUpCredits(icon('close'))
let flight = 0
/** Flies to where a place of this many metres across fills the view, above the ground there. */
async function flyAbove(lon: number, lat: number, size: number) {
	const mine = ++flight
	const away = Math.max(200, size * 1.2)
	const pitch = -40
	const timeout = new Promise<number>((resolve) => setTimeout(resolve, 5000, 0))
	const height = await Promise.race([groundHeight(lon, lat).catch(() => 0), timeout])
	if (mine !== flight) return // another place was chosen meanwhile
	// a sheet over the lower half of a phone's screen moves the middle of what is left up
	const down = CesiumMath.toRadians(card.coversFrom === undefined ? -pitch : -pitch - 11)
	goTo([lon, lat - (away * Math.cos(down)) / 111_320, height + away * Math.sin(down), 0, pitch], 2.5)
}
/** Moves the map up if the sheet that just opened covers this point. */
function keepVisible(point: Cartesian3) {
	const top = card.coversFrom
	const at = scene.cartesianToCanvasCoordinates(point)
	if (top === undefined || !at || at.y < top - 30 || Cartesian3.distance(point, camera.positionWC) > 100_000) return
	// where that spot of the screen meets the ground, taken as flat around the point: the real ground may still be loading
	const ray = camera.getPickRay(new Cartesian2(at.x, top / 2 + 30))
	const flat = Plane.fromPointNormal(point, scene.globe.ellipsoid.geodeticSurfaceNormal(point))
	const there = ray && IntersectionTests.rayPlane(ray, flat)
	if (!there || Cartesian3.distance(there, point) > 3 * Cartesian3.distance(point, camera.positionWC)) return
	const shift = Cartesian3.subtract(point, there, new Cartesian3())
	camera.flyTo({
		destination: Cartesian3.add(camera.positionWC, shift, shift),
		orientation: { heading: camera.heading, pitch: camera.pitch, roll: 0 },
		duration: seconds(0.5),
	})
}
/** Flies to where all of an area can be seen from above, beside the card. */
function flyOver(box: [number, number, number, number]) {
	flight++
	const phone = card.coversFrom !== undefined
	const wide = scene.canvas.clientWidth
	camera.flyTo({
		destination: above(camera, box, phone || wide < 700 ? 0 : 400 / wide, phone ? 0.45 : 0),
		orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
		duration: seconds(2.5),
	})
}
/** Selects a country, region or town: its card, and its outline as soon as that is known. */
async function selectArea(hint: AreaHint & { type?: string; box?: [number, number, number, number] }, fly = true) {
	const place = {
		lon: hint.lon,
		lat: hint.lat,
		name: hint.name,
		detail: hint.detail,
		type: hint.type,
		osm: hint.osm,
		area: true,
	}
	const mine = flight + 1
	void outline.show(undefined)
	void card.show(place)
	if (fly) {
		if (hint.box) flyOver(hint.box)
		else if (hint.size > 5000) {
			const d = hint.size / 222_000
			const e = d / Math.cos(CesiumMath.toRadians(hint.lat))
			flyOver([hint.lon - e, hint.lat - d, hint.lon + e, hint.lat + d])
		} else flyAbove(hint.lon, hint.lat, hint.size)
	}
	const started = performance.now()
	try {
		const area = await findArea(hint)
		if (card.place !== place) return
		if (!area) {
			place.area = false // a village without borders of its own gets a marker
			return
		}
		place.osm = area.osm
		void outline.show(area)
		saveView()
		// now that its size is known, unless the visitor already moved on
		if (fly && !hint.box && flight === mine && performance.now() - started < 6000) flyOver(area.box)
		return area
	} catch (error) {
		if (card.place !== place) return
		console.error(error)
		place.area = false
	}
}
/** Opens the card of a warp, which stays marked on the map. */
function showWarp({ name, command, lon, lat, height }: Warp) {
	return card.show({ name, type: 'Warp', command, lon, lat, height })
}
setUpSearch({
	choose(result) {
		if (result.kind === 'player') return void players.visit(result.name)
		if (result.kind === 'place' || result.kind === 'area') return void selectArea(result)
		const warp = result.kind === 'warp' && warps.at(result.lon, result.lat)
		if (warp) void showWarp(warp)
		else card.show(result)
		flyAbove(result.lon, result.lat, result.size)
	},
	players: (text) => players.find(text),
	warps: (text) => warps.find(text),
	near() {
		const { longitude, latitude, height } = camera.positionCartographic
		return height < 300_000
			? { lon: CesiumMath.toDegrees(longitude), lat: CesiumMath.toDegrees(latitude) }
			: undefined
	},
})
new ScreenSpaceEventHandler(scene.canvas).setInputAction((click: { position: Cartesian2 }) => {
	if (players.visit(scene.pick(click.position, PHONE ? 25 : 5, PHONE ? 25 : 5)?.id)) return
	// names can be clicked as well
	const label = names.at(click.position.x, click.position.y, PHONE ? 20 : 10)
	if (label?.warp) {
		const { warp } = label
		void showWarp(warp)
		if (camera.positionCartographic.height > 5000) void flyAbove(warp.lon, warp.lat, 150)
		else keepVisible(card.position)
		return
	}
	if (label?.area) return void selectArea({ ...label, size: label.size }, true)
	if (label) return void card.show({ lon: label.lon, lat: label.lat, name: label.name })
	const ray = camera.getPickRay(click.position)
	const hit =
		scene.pickPosition(click.position) ??
		(ray && scene.globe.pick(ray, scene)) ??
		camera.pickEllipsoid(click.position)
	if (!hit) return card.close()
	const at = Cartographic.fromCartesian(hit)
	const place = { lon: CesiumMath.toDegrees(at.longitude), lat: CesiumMath.toDegrees(at.latitude), height: at.height }
	card.show(place).then(() => card.place === place && keepVisible(hit)) // the sheet grows when the team is known
	keepVisible(hit)
}, ScreenSpaceEventType.LEFT_CLICK)
const [placeLat, placeLon] = (placePart ?? '').split(',').map(Number)
const sharedArea = /,([RWN]\d+)$/.exec(placePart ?? '')?.[1]
const shared = Math.abs(placeLat) <= 90 && Math.abs(placeLon) <= 180 ? { lon: placeLon, lat: placeLat } : undefined
const sharedShown = shared && !sharedArea ? card.show(shared) : undefined
if (shared && sharedArea) {
	findArea({ ...shared, osm: sharedArea, size: 0 }).then(
		(a) => {
			if (a) void selectArea({ ...a, size: 0 }, false)
			else void card.show(shared)
		},
		() => void card.show(shared),
	)
}

// --- around the map ---
const home = document.querySelector<HTMLButtonElement>('#home')!
home.append(icon('globe'))
home.onclick = () => {
	flight++
	card.close()
	goTo(planet(), 2)
}
document.querySelector('#clear')!.append(icon('close'))
document.querySelector('#magnifier')!.append(icon('search'))
document.head.append(
	Object.assign(document.createElement('link'), {
		rel: 'icon',
		href: `data:image/svg+xml,${encodeURIComponent(iconSvg('globe'))}`,
	}),
)
const messages = new Messages()
setUpControls(
	viewer,
	(text) => messages.say(text),
	(lon, lat) => {
		card.close()
		flyAbove(lon, lat, 600)
	},
)
const panel = new LayerPanel(layers, () => camera.positionCartographic.height, saveView)
players.onCount = (count) => panel.setCount(players, count)
const online = new OnlineList(
	players,
	(name) => {
		flight++
		card.close()
		players.visit(name)
	},
	() => {
		players.enabled = true
		void players.update()
		panel.refresh()
		online.refresh()
		saveView()
	},
)
document.querySelector('#controls [aria-controls=layers]')!.after(online.button)
void setUpExplore((build) => {
	card.show(build)
	flyAbove(build.lon, build.lat, build.size)
})
const seeHeight = () => {
	const far = camera.positionCartographic.height > FAR
	scene.globe.maximumScreenSpaceError = far && !PHONE ? 1 : 2 // the whole planet is only a few tiles, so it can be sharp
	panel.refresh()
}
seeHeight()
camera.percentageChanged = 0.1
camera.changed.addEventListener(seeHeight)

camera.moveEnd.addEventListener(() => {
	saveView()
	seeHeight()
	layers.forEach((l) => l.update())
})
const ground = new Ground(viewer, generated.style)
layers.forEach((l) => l.update())

// --- world ---
let groundTime = 0
const pace = new Pace(viewer, {
	busy: () =>
		world.busy ||
		players.moving ||
		names.fading ||
		borders.waiting() + names.waiting() > 0 ||
		!scene.globe.tilesLoaded,
	drifts: () => clouds.strength > 0,
})
const quality = new Quality(viewer, world, pace)
setUpLoadingBar(() => world.waiting() + borders.waiting() + names.waiting() + (scene.globe.tilesLoaded ? 0 : 1))
async function refresh() {
	try {
		const manifest = await world.refresh()
		// redrawing the planet is heavier than swapping a changed cell, and only matters from far away
		if (Date.now() - groundTime > GROUND_REFRESH_MINUTES * 60_000) {
			// the picture reaches much farther than the builds; changes beyond that are seen after flying there
			if (ground.update(manifest, (g) => world.distance(g.center) < 300_000 + g.radius * 1000)) {
				groundTime = Date.now()
				roads.update()
			}
		}
		messages.setProblem('')
	} catch (error) {
		console.error(error)
		messages.setProblem('The builds cannot be loaded. Trying again.')
	}
}
await refresh()
const loadNear = () => void world.move().catch((error) => console.error(error)) // the next refresh tries again and tells the visitor
camera.changed.addEventListener(loadNear)
camera.moveEnd.addEventListener(loadNear)
if (shared && sharedShown) {
	const untouched = camera.positionWC.clone()
	// once the sheet has its size and the ground has settled, unless the visitor already moved on
	sharedShown!.then(async () => {
		let last = new Cartesian3()
		let still = 0
		for (let i = 0; i < 40 && still < 3; i++) {
			await new Promise((resolve) => setTimeout(resolve, 500))
			still = world.waiting() === 0 && Cartesian3.distance(last, card.position) < 1 ? still + 1 : 0
			last = card.position.clone()
		}
		if (card.place === shared && Cartesian3.distance(untouched, camera.positionWC) < 5) keepVisible(card.position)
	})
}
setInterval(refresh, REFRESH_SECONDS * 1000)

// for the checks in tools/
Object.assign(window, {
	bteEarth: { viewer, world, layers, names, borders, players, warps, card, outline, clouds, pace, quality, goTo },
})
