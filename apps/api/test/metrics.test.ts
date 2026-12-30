import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { add, count, kindOf, nothing, write } from '../src/metrics.ts'

test('addresses fall into a few fixed kinds', () => {
	const kinds = {
		'/': 'page',
		'/?a=1': 'page',
		'/tiles/manifest.json': 'builds',
		'/land/3/1/2': 'ground',
		'/assets/a.js': 'program',
		'/api/search?q=x': 'search',
		'/api/roads/1/2/3': 'roads',
		'/api/searching': 'other',
		'/wp-login.php': 'other',
	}
	for (const [url, kind] of Object.entries(kinds)) assert.equal(kindOf(url), kind, url)
})

test('counts answers with their size, also on a connection that is used again', async () => {
	const counts = nothing()
	const server = http
		.createServer((req, res) => {
			count(counts, req, res)
			if (req.url === '/') res.end('x'.repeat(5000))
			else res.writeHead(404).end()
		})
		.listen(0, '127.0.0.1')
	await new Promise((resolve) => server.once('listening', resolve))
	const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
	const { port } = server.address() as AddressInfo
	for (const [path, accept] of [
		['/', 'text/html,*/*'],
		['/', 'text/html'],
		['/', '*/*'],
		['/nothing', ''],
	])
		await new Promise<void>((resolve, reject) =>
			http
				.get({ port, path, agent, headers: { accept } }, (res) => res.resume().on('end', resolve))
				.on('error', reject),
		)
	await new Promise((resolve) => setTimeout(resolve, 50))
	agent.destroy()
	server.close()
	assert.deepEqual(counts.requests, { 'page 200': 2, 'check 200': 1, 'other 404': 1 })
	assert.ok(counts.bytes.page > 10_000 && counts.bytes.page < 11_000, `${counts.bytes.page}`)
	assert.ok(counts.bytes.other < 500, `${counts.bytes.other}`)
})

test('adds processes up and writes a cumulative histogram', () => {
	const one = {
		requests: { 'page 200': 2 },
		bytes: { page: 10 },
		times: { page: [1, 0, 0, 0, 0, 0, 1] },
		seconds: { page: 40 },
	}
	const text = write(add(add(nothing(), one), one), { processes: 2, restarts: 0, refreshed: { 'teams.json': 5 } })
	for (const line of [
		'bteearth_web_requests_total{kind="page",status="200"} 4',
		'bteearth_web_sent_bytes_total{kind="page"} 20',
		'bteearth_web_request_seconds_bucket{kind="page",le="0.01"} 2',
		'bteearth_web_request_seconds_bucket{kind="page",le="30"} 2',
		'bteearth_web_request_seconds_bucket{kind="page",le="+Inf"} 4',
		'bteearth_web_request_seconds_sum{kind="page"} 80',
		'bteearth_web_request_seconds_count{kind="page"} 4',
		'bteearth_web_processes 2',
		'bteearth_source_refreshed_timestamp_seconds{file="teams.json"} 5',
	])
		assert.ok(text.split('\n').includes(line), line)
	assert.ok(!text.includes('bteearth_cache_bytes'), 'unknown numbers are left out')
	assert.equal(one.requests['page 200'], 2)
})
