// Numbers for Prometheus, on a port of their own (METRICS_PORT) because they are not meant for the public.
// Every web process counts its own visitors; the first process adds them up.
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'

/** Upper ends of the waiting times that are told apart, in seconds. */
const SECONDS = [0.01, 0.05, 0.25, 1, 5, 30]

/** Counted since the start, by "kind status". The last number of `times` is for everything slower. */
export interface Counts {
	requests: Record<string, number>
	bytes: Record<string, number>
	times: Record<string, number[]>
	seconds: Record<string, number>
}

export const nothing = (): Counts => ({ requests: {}, bytes: {}, times: {}, seconds: {} })

/** What an address is for. Only fixed words, whatever strangers ask for. */
export function kindOf(url: string): string {
	const p = url.split('?')[0]
	if (p === '/' || p === '/index.html') return 'page'
	if (p.startsWith('/tiles/')) return 'builds'
	if (p.startsWith('/land/')) return 'ground'
	if (p.startsWith('/assets/') || p.startsWith('/cesium/')) return 'program'
	return (
		/^\/api\/(borders|roads|names|places|claims|search|find|area|place|players|warps|skin|heads|health)(\/|$)/.exec(
			p,
		)?.[1] ?? 'other'
	)
}

/** Counts a request once it is answered, or once the visitor gives up on it. */
export function count(counts: Counts, req: IncomingMessage, res: ServerResponse) {
	const start = performance.now()
	const { socket } = req
	const before = socket.bytesWritten
	res.once('close', () => {
		// health checks ask for the page as well, but only browsers want HTML
		const asked = kindOf(req.url!)
		const kind = asked === 'page' && !/\btext\/html\b/.test(req.headers.accept ?? '') ? 'check' : asked
		const status = res.writableFinished ? String(res.statusCode) : 'left'
		const key = `${kind} ${status}`
		const seconds = (performance.now() - start) / 1000
		counts.requests[key] = (counts.requests[key] ?? 0) + 1
		counts.bytes[kind] = (counts.bytes[kind] ?? 0) + socket.bytesWritten - before
		counts.seconds[kind] = (counts.seconds[kind] ?? 0) + seconds
		const slot = SECONDS.findIndex((limit) => seconds <= limit)
		;(counts.times[kind] ??= Array(SECONDS.length + 1).fill(0))[slot < 0 ? SECONDS.length : slot]++
	})
}

export function add(sum: Counts, more: Counts): Counts {
	for (const what of ['requests', 'bytes', 'seconds'] as const)
		for (const [key, n] of Object.entries(more[what])) sum[what][key] = (sum[what][key] ?? 0) + n
	for (const [kind, slots] of Object.entries(more.times))
		sum.times[kind] = slots.map((n, i) => n + (sum.times[kind]?.[i] ?? 0))
	return sum
}

/** Facts that are looked up when Prometheus asks. Undefined ones are left out. */
export interface Facts {
	processes: number
	restarts: number
	/** What /api/health answers. */
	problems?: number
	cacheBytes?: number
	cacheLimit?: number
	/** When each copy of the BTE API's data was refreshed, in seconds since 1970. */
	refreshed: Record<string, number>
}

export function write(counts: Counts, facts: Facts): string {
	const out: string[] = []
	const metric = (
		name: string,
		type: string,
		help: string,
		lines: [labels: string, value: number | undefined][],
		suffixed = false,
	) => {
		const known = lines.filter(([, value]) => value !== undefined)
		if (known.length)
			out.push(
				`# HELP ${name} ${help}`,
				`# TYPE ${name} ${type}`,
				...known.map(([labels, value]) => `${name}${suffixed || !labels ? labels : `{${labels}}`} ${value}`),
			)
	}
	metric(
		'bteearth_web_requests_total',
		'counter',
		'Requests of visitors by what they are for; "left" means that the visitor did not wait for the end',
		Object.entries(counts.requests).map(([key, n]) => [
			`kind="${key.split(' ')[0]}",status="${key.split(' ')[1]}"`,
			n,
		]),
	)
	metric(
		'bteearth_web_sent_bytes_total',
		'counter',
		'Bytes sent to visitors',
		Object.entries(counts.bytes).map(([kind, n]) => [`kind="${kind}"`, n]),
	)
	metric(
		'bteearth_web_request_seconds',
		'histogram',
		'Time until an answer was sent',
		Object.entries(counts.times).flatMap(([kind, slots]) => {
			let sum = 0
			return [
				...slots.map((n, i): [string, number] => [
					`_bucket{kind="${kind}",le="${SECONDS[i] ?? '+Inf'}"}`,
					(sum += n),
				]),
				[`_sum{kind="${kind}"}`, counts.seconds[kind]] as [string, number],
				[`_count{kind="${kind}"}`, sum] as [string, number],
			]
		}),
		true,
	)
	metric('bteearth_web_processes', 'gauge', 'Web processes that are running', [['', facts.processes]])
	metric('bteearth_web_process_restarts_total', 'counter', 'Web processes that stopped and were started again', [
		['', facts.restarts],
	])
	metric('bteearth_web_problems', 'gauge', 'Things that visitors are missing; /api/health lists them', [
		['', facts.problems],
	])
	metric(
		'bteearth_cache_bytes',
		'gauge',
		'Size of the ground, roads, names and skins that are kept, measured once a day',
		[['', facts.cacheBytes]],
	)
	metric('bteearth_cache_limit_bytes', 'gauge', 'Above this size the least used part is deleted', [
		['', facts.cacheLimit],
	])
	metric(
		'bteearth_source_refreshed_timestamp_seconds',
		'gauge',
		'When a copy of data from the BTE API was last refreshed',
		Object.entries(facts.refreshed).map(([file, time]) => [`file="${file}"`, time]),
	)
	return out.join('\n') + '\n'
}

/** @param look gives the numbers at this moment */
export function serveMetrics(port: number, host: string, look: () => Promise<{ counts: Counts; facts: Facts }>) {
	http.createServer((req, res) => {
		if (req.url !== '/metrics') return void res.writeHead(404).end()
		look().then(
			({ counts, facts }) =>
				res
					.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' })
					.end(write(counts, facts)),
			(error) => {
				console.error('Metrics failed:', error)
				res.writeHead(500).end()
			},
		)
	}).listen(port, host, () => console.log(`Metrics on http://${host}:${port}/metrics`))
}

/** What the cache folder says about itself. */
export function cacheFacts(folder: string): Pick<Facts, 'cacheBytes' | 'refreshed'> {
	const refreshed: Facts['refreshed'] = {}
	for (const file of ['claims.geojson', 'claim-details.json', 'teams.json']) {
		const info = fs.statSync(path.join(folder, file), { throwIfNoEntry: false })
		if (info) refreshed[file] = Math.floor(info.mtimeMs / 1000)
	}
	let text = ''
	try {
		text = fs.readFileSync(path.join(folder, 'trimmed'), 'utf8')
	} catch {
		// not measured yet
	}
	return { refreshed, cacheBytes: /^\d+$/.test(text) ? Number(text) : undefined }
}
