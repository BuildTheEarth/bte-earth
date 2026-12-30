import { BoundingSphere, Cartesian2, Cartesian3, HeadingPitchRange, Math as CesiumMath, type Viewer } from 'cesium'
import { icon } from './icons'

/** 0 for people who asked their device for less motion. */
export const seconds = (s: number) => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : s)

/** The point on the map in the middle of the screen. */
function middle({ scene, camera }: Viewer): Cartesian3 | undefined {
	const at = new Cartesian2(scene.canvas.clientWidth / 2, scene.canvas.clientHeight / 2)
	return scene.pickPosition(at) ?? camera.pickEllipsoid(at)
}

/** Compass, tilt, zoom and "my location". Fingers can zoom by themselves, so CSS hides those buttons on touch screens. */
export function setUpControls(
	viewer: Viewer,
	say: (text: string) => void,
	goThere: (lon: number, lat: number) => void,
) {
	const { camera, scene } = viewer
	const box = document.querySelector('#controls')!
	const add = (label: string, content: Element | string, className: string, act: () => void) => {
		const button = document.createElement('button')
		button.type = 'button'
		button.ariaLabel = button.title = label
		button.className = className
		button.append(content)
		button.onclick = act
		box.append(button)
		return button
	}
	const turn = (heading: number, pitch: number) => {
		const target = middle(viewer)
		if (target)
			camera.flyToBoundingSphere(new BoundingSphere(target, 1), {
				offset: new HeadingPitchRange(heading, pitch, Cartesian3.distance(camera.positionWC, target)),
				duration: seconds(0.7),
			})
		else camera.setView({ orientation: { heading, pitch, roll: 0 } })
	}
	const zoom = (part: number) => {
		const target =
			middle(viewer) ??
			Cartesian3.add(
				camera.positionWC,
				Cartesian3.multiplyByScalar(camera.directionWC, camera.positionCartographic.height, new Cartesian3()),
				new Cartesian3(),
			)
		if (
			part < 0 &&
			camera.positionCartographic.height > scene.screenSpaceCameraController.maximumZoomDistance * 0.9
		)
			return
		camera.flyTo({
			destination: Cartesian3.lerp(camera.positionWC, target, part, new Cartesian3()),
			orientation: { heading: camera.heading, pitch: camera.pitch, roll: 0 },
			duration: seconds(0.35),
		})
	}

	const needle = icon('compass') as SVGElement
	add('Turn north up', needle, 'compass', () => turn(0, camera.pitch))
	const flat = () => camera.pitch < CesiumMath.toRadians(-75)
	const tilt = add('Look from the side', '3D', 'tilt', () =>
		turn(camera.heading, CesiumMath.toRadians(flat() ? -35 : -89.9)),
	)
	add('Zoom in', icon('plus'), 'zoom', () => zoom(0.5))
	add('Zoom out', icon('minus'), 'zoom', () => zoom(-1))
	if (navigator.geolocation && isSecureContext)
		add('Go to my location', icon('locate'), 'locate', () => {
			say('Finding your location')
			navigator.geolocation.getCurrentPosition(
				({ coords }) => {
					say('')
					goThere(coords.longitude, coords.latitude)
				},
				(error) =>
					say(
						error.code === error.PERMISSION_DENIED
							? 'Allow location access in your browser to go there'
							: 'Your location could not be found',
					),
				{ timeout: 15_000, maximumAge: 60_000 },
			)
		})

	let heading = NaN
	let wasFlat: boolean | undefined
	scene.postRender.addEventListener(() => {
		if (camera.heading !== heading) needle.style.transform = `rotate(${-(heading = camera.heading)}rad)`
		if (flat() === wasFlat) return
		wasFlat = flat()
		tilt.textContent = wasFlat ? '3D' : '2D'
		tilt.ariaLabel = tilt.title = wasFlat ? 'Look from the side' : 'Look straight down'
	})
}
