import { Event, ImageryLayer, type ImageryProvider, type Viewer } from 'cesium'
import { pool } from '../ground/pool'
import type { Layer } from './layers'
import type { MapNames } from './names'
import { PHONE } from '../quality'
import type { SoftGlobe } from '../globe/soft'
import { tilingScheme } from '../globe/terrain'
import type { MinecraftWorld } from '../world/world'

/** Roads for the globe, where there are no blocks. */
class RoadImagery {
	readonly tilingScheme = tilingScheme
	readonly rectangle = tilingScheme.rectangle
	readonly tileWidth = 256
	readonly tileHeight = 256
	readonly minimumLevel = 0
	readonly maximumLevel = 14
	readonly errorEvent = new Event()
	readonly hasAlphaChannel = true
	readonly credit = undefined
	readonly proxy = undefined
	readonly tileDiscardPolicy = undefined
	getTileCredits() {
		return []
	}
	pickFeatures() {
		return undefined
	}
	requestImage(x: number, y: number, z: number): Promise<ImageBitmap> | undefined {
		// after the ground itself; Cesium asks again if the threads are busy
		return pool.room ? pool.run({ kind: 'roadImage', x, y, z, size: PHONE ? 256 : 512 }, x, y, 5000) : undefined
	}
}

/** Roads and street names from OpenStreetMap, painted on whatever ground there is. */
export class RoadsLayer implements Layer {
	readonly definition = {
		id: 'roads',
		name: 'Roads',
		icon: 'roads',
		hint: 'With street names',
		defaultOn: true,
	} as const
	private images?: ImageryLayer

	constructor(
		private readonly viewer: Viewer,
		private readonly world: MinecraftWorld,
		private readonly soft: () => SoftGlobe,
		private readonly names: MapNames,
		public enabled: boolean,
	) {}

	update() {
		this.world.showRoads(this.enabled)
		this.names.show('names', this.enabled)
		if (this.enabled && !this.images) {
			this.images = this.viewer.imageryLayers.addImageryProvider(new RoadImagery() as unknown as ImageryProvider)
			this.soft().add(this.images)
		}
		if (!this.images) return
		this.images.show = this.enabled
		this.viewer.imageryLayers.raiseToTop(this.images) // the ground may have been drawn anew
	}
}
