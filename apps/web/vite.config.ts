import fs from 'node:fs'
import path from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import { createApp } from '../api/src/app.ts'
import { Geocoder } from '../api/src/geocoder.ts'
import { sendFile } from '../api/src/http.ts'

const root = import.meta.dirname
const cesium = path.join(root, '../../node_modules/cesium/Build/Cesium')
const data = path.resolve(root, '../../data')

/** Runs the API inside the development server and adds Cesium's own files to both development and build. */
function backend(): Plugin {
	return {
		name: 'bte-earth',
		configureServer(server) {
			server.middlewares.use('/cesium', (req, res) => void sendFile(req, res, cesium, req.url!))
			server.middlewares.use(
				createApp({
					tiles: path.resolve(process.env.TILES_DIR ?? path.join(data, 'tiles')),
					cache: path.join(data, 'cache'),
					players: process.env.PLAYERS_URL,
					areas: path.join(data, 'areas.geojson'),
					geocoder: new Geocoder('https://nominatim.openstreetmap.org', 'minecraft-earth-map/1.0', 1100),
				}),
			)
		},
		writeBundle(options) {
			for (const f of ['Assets', 'ThirdParty', 'Workers', 'Widgets'])
				fs.cpSync(path.join(cesium, f), path.join(options.dir!, 'cesium', f), { recursive: true })
		},
	}
}

export default defineConfig({
	root,
	define: { CESIUM_BASE_URL: JSON.stringify('/cesium/') },
	plugins: [backend()],
	worker: { format: 'es' },
	build: { chunkSizeWarningLimit: 6000 },
})
