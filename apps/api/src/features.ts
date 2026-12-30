import fs from 'node:fs'
import type { Box } from './squares.ts'

/** Points in lists of any depth, as in GeoJSON. */
type Nested = number[] | Nested[]

export interface Feature {
	type: 'Feature'
	properties: Record<string, unknown>
	geometry: { type: string; coordinates: Nested }
}
export interface Indexed {
	feature: Feature
	box: Box
}

const isPoint = (c: Nested): c is number[] => typeof c[0] === 'number'

function boxOf(feature: Feature): Box {
	const box: Box = [Infinity, Infinity, -Infinity, -Infinity]
	const visit = (c: Nested) => {
		if (!isPoint(c)) return c.forEach(visit)
		box[0] = Math.min(box[0], c[0])
		box[1] = Math.min(box[1], c[1])
		box[2] = Math.max(box[2], c[0])
		box[3] = Math.max(box[3], c[1])
	}
	visit(feature.geometry.coordinates)
	return box
}

const collections = new Map<string, { time: number; features: Indexed[] }>()

/** The features of a GeoJSON file, which are remembered until the file changes. */
export function readFeatures(file: string): Indexed[] {
	const time = fs.statSync(file).mtimeMs
	let entry = collections.get(file)
	if (entry?.time !== time) {
		entry = {
			time,
			features: JSON.parse(fs.readFileSync(file, 'utf8')).features.map((feature: Feature) => ({
				feature,
				box: boxOf(feature),
			})),
		}
		collections.set(file, entry)
	}
	return entry!.features
}
