import type { Layer } from '../layers/layers'

/**
 * Generated ground in the flat colours of a paper map, so that it is not taken for a build.
 * By land cover, as in ground/palette.ts.
 */
export const SHADES: Record<string, number> = {
	trees: 0xb4d8ae,
	shrubs: 0xd6e3be,
	grass: 0xcfe8c2,
	crops: 0xefebcb,
	built: 0xe4e5e9,
	bare: 0xf1e5c9,
	snow: 0xfafdff,
	water: 0x86bef3,
	wetland: 0xbde0d3,
	mangroves: 0xa4d3b0,
	moss: 0xdce6d2,
}

/** How the ground is drawn where no team has sent chunks: as a paper map, or as Minecraft would make it. */
export type Style = 'paper' | 'natural'
/** The paper map is solid up to the first height of the camera and gone from the second, in metres. In between one sees the natural colours through it. */
const PAPER_UNTIL = 2e6
const SPACE_FROM = 6e6

/** How much of the paper map there is, from 0 to 1. */
export function paperAt(height: number): number {
	const t = Math.max(0, Math.min(1, Math.log(height / PAPER_UNTIL) / Math.log(SPACE_FROM / PAPER_UNTIL)))
	return 1 - t * t * (3 - 2 * t)
}

/** Shows the ground that the map makes itself as Minecraft terrain, with grass, trees and fields, instead of as a paper map. */
export class GeneratedTerrain implements Layer {
	readonly definition = {
		id: 'terrain',
		name: 'Generated terrain',
		icon: 'ground',
		hint: 'Grass and trees where nobody has built yet',
		defaultOn: false,
	} as const

	constructor(
		private readonly show: (style: Style) => void,
		public enabled: boolean,
	) {}

	get style(): Style {
		return this.enabled ? 'natural' : 'paper'
	}

	update() {
		this.show(this.style)
	}
}
