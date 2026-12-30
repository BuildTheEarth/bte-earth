// The public web server: the map page, the converted worlds and the data for the layers.
import cluster from 'node:cluster'
import http from 'node:http'
import path from 'node:path'
import { createApp } from './app.ts'
import { DAY, fail, FOREVER, sendFile } from './http.ts'
import { Geocoder } from './geocoder.ts'
import { add, cacheFacts, count, nothing, serveMetrics, type Counts } from './metrics.ts'

const {
	TILES_DIR,
	CACHE_DIR,
	FRONTEND_DIR,
	PLAYERS_URL,
	AREAS_FILE,
	PORT = '8080',
	HOST = '127.0.0.1',
	PROCESSES = '2',
	CACHE_GB = '50',
	METRICS_PORT,
	GEOCODER_URL = 'https://nominatim.openstreetmap.org',
	GEOCODER_AGENT = 'minecraft-earth-map/1.0',
} = process.env
if (!TILES_DIR || !CACHE_DIR || !FRONTEND_DIR) {
	console.error(
		'Set TILES_DIR, CACHE_DIR and FRONTEND_DIR (apps/frontend/dist after "npm run build"). Optional: PLAYERS_URL, AREAS_FILE, PORT, HOST, PROCESSES, CACHE_GB, METRICS_PORT, GEOCODER_URL, GEOCODER_AGENT.',
	)
	process.exit(2)
}

if (cluster.isPrimary) {
	// This process only takes in connections and passes them on. A busy Node process does that too slowly:
	// when many people arrive at once, they would wait for seconds before their first answer.
	const count = Math.max(1, Math.floor(Number(PROCESSES)) || 1)
	let stopping = false
	let restarts = 0
	/** The newest numbers of every process that runs, and those of the ones that stopped, so that the sums never go down. */
	const running = new Map<number, Counts>()
	const stopped = nothing()
	for (let i = 0; i < count; i++) cluster.fork()
	cluster.on('message', (worker, counts: Counts) => running.set(worker.id, counts))
	cluster.on('exit', (worker, code, signal) => {
		if (stopping) return
		restarts++
		add(stopped, running.get(worker.id) ?? nothing())
		running.delete(worker.id)
		console.error(`A web process stopped (${signal ?? code}), starting another`)
		setTimeout(() => stopping || cluster.fork(), 1000)
	})
	for (const signal of ['SIGTERM', 'SIGINT'] as const)
		process.on(signal, () => {
			stopping = true
			for (const worker of Object.values(cluster.workers ?? {})) worker?.process.kill()
			process.exit(0)
		})
	let ready = 0
	cluster.on('listening', () => {
		if (++ready === count) console.log(`Listening on http://${HOST}:${PORT} with ${count} processes`)
	})
	if (METRICS_PORT)
		serveMetrics(Number(METRICS_PORT), HOST, async () => ({
			counts: [...running.values()].reduce(add, add(nothing(), stopped)),
			facts: {
				processes: Object.keys(cluster.workers ?? {}).length,
				restarts,
				cacheLimit: Number(CACHE_GB) * 1e9 || undefined,
				...cacheFacts(path.resolve(CACHE_DIR)),
				problems: await fetch(`http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}/api/health`, {
					signal: AbortSignal.timeout(8000),
				})
					.then((r) => r.json() as Promise<{ problems: unknown[] }>)
					.then((answer) => answer.problems.length)
					.catch(() => undefined),
			},
		}))
} else serve()

function serve() {
	const app = createApp({
		tiles: path.resolve(TILES_DIR!),
		cache: path.resolve(CACHE_DIR!),
		cacheLimit: Number(CACHE_GB) * 1e9 || undefined,
		players: PLAYERS_URL,
		areas: AREAS_FILE && path.resolve(AREAS_FILE),
		// all processes together ask at most once per second
		geocoder: GEOCODER_URL
			? new Geocoder(GEOCODER_URL, GEOCODER_AGENT, 1100 * Math.max(1, Math.floor(Number(PROCESSES)) || 1))
			: undefined,
	})
	const web = path.resolve(FRONTEND_DIR!)
	const counts = nothing()
	if (METRICS_PORT) setInterval(() => process.send!(counts), 5000).unref()
	const server = http.createServer({ keepAliveTimeout: 65_000 }, (req, res) => {
		if (METRICS_PORT) count(counts, req, res)
		if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405)
		app(req, res, () => {
			const p = req.url!.split('?')[0]
			// everything in assets has its content hash in the name
			sendFile(req, res, web, p === '/' ? '/index.html' : p, {
				'Cache-Control': p.startsWith('/assets/') ? FOREVER : p.startsWith('/cesium/') ? DAY : 'no-cache',
			}).catch((error) => {
				console.error(req.url, error)
				if (res.headersSent) res.destroy()
				else fail(res, 502)
			})
		})
	})
	// many people can arrive in the same second, for example after an announcement: let their connections wait instead of refusing them
	server.listen({ port: Number(PORT), host: HOST, backlog: 4096 })
}
