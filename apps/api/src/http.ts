import fsp from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

const TYPES: Record<string, string> = {
	'.html': 'text/html',
	'.json': 'application/json',
	'.geojson': 'application/json',
	'.png': 'image/png',
	'.tile': 'application/octet-stream',
	'.js': 'text/javascript',
	'.css': 'text/css',
	'.wasm': 'application/wasm',
	'.xml': 'text/xml',
	'.jpg': 'image/jpeg',
	'.svg': 'image/svg+xml',
}
export const FOREVER = 'public, max-age=31536000, immutable'
export const DAY = 'public, max-age=86400'
/** For data that almost never changes. When its form changes, its address has to change as well, as browsers keep the old one. */
export const MONTH = 'public, max-age=2592000'

const SMALLER = new Set(['.html', '.json', '.js', '.css', '.svg', '.xml', '.bin', '.wasm'])
const MAX_PACKED_FILE = 20 << 20
const MAX_PACKED = 200 << 20
export const pack = promisify(gzip)

/** Compressed copies of files that are asked for often, the most recently used last. */
const packed = new Map<string, { etag: string; data: Promise<Buffer>; size: number }>()
let packedSize = 0

function packFile(file: string, etag: string, size: number): Promise<Buffer> {
	let entry = packed.get(file)
	if (entry) packed.delete(file)
	if (entry?.etag !== etag) {
		if (entry) packedSize -= entry.size
		const made = (entry = {
			etag,
			size: 0,
			data: fsp.readFile(file).then((data) => pack(data, { level: size > 1 << 20 ? 6 : 9 })),
		})
		made.data.then(
			(data) => {
				if (packed.get(file) === made) packedSize += made.size = data.length
				for (const [name, old] of packed) {
					if (packedSize <= MAX_PACKED) break
					packed.delete(name)
					packedSize -= old.size
				}
			},
			() => packed.get(file) === made && packed.delete(file),
		)
	}
	packed.set(file, entry)
	return entry.data
}

export const accepts = (req: IncomingMessage) => /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))

/** Answers with a file. Browsers that already have this version only hear that. */
export async function sendFile(
	req: IncomingMessage,
	res: ServerResponse,
	base: string,
	url: string,
	headers: Record<string, string> = {},
) {
	let name: string
	try {
		name = decodeURIComponent(url.split('?')[0])
	} catch {
		return fail(res, 400)
	}
	if (name.includes('\0')) return fail(res, 400)
	const file = path.normalize(path.join(base, name))
	if (!file.startsWith(base + path.sep)) return fail(res, 404)
	const handle = await fsp.open(file).catch((error) => {
		if (['ENOENT', 'ENOTDIR', 'EISDIR', 'ENAMETOOLONG'].includes(error.code)) return undefined
		throw error
	})
	if (!handle) return fail(res, 404)
	try {
		const info = await handle.stat()
		if (!info.isFile()) return fail(res, 404)
		const type = path.extname(file)
		const smaller =
			!headers['Content-Encoding'] && SMALLER.has(type) && info.size > 1000 && info.size < MAX_PACKED_FILE
		const etag = `W/"${Math.floor(info.mtimeMs / 1000).toString(36)}-${info.size.toString(36)}"`
		const all: Record<string, string | number> = {
			'Content-Type': TYPES[type] ?? 'application/octet-stream',
			ETag: etag,
			...(smaller && { Vary: 'Accept-Encoding' }),
			...headers,
		}
		if (req.headers['if-none-match'] === etag) {
			res.writeHead(304, all)
			return void res.end()
		}
		if (smaller && accepts(req)) {
			const data = await packFile(file, etag, info.size)
			res.writeHead(200, { ...all, 'Content-Encoding': 'gzip', 'Content-Length': data.length })
			return void res.end(data)
		}
		res.writeHead(200, { ...all, 'Content-Length': info.size })
		if (req.method === 'HEAD' || !info.size) return void res.end()
		if (info.size < 1 << 20) return void res.end(await handle.readFile()) // much less work than a stream
		// also closes the file when the visitor leaves halfway
		await pipeline(handle.createReadStream({ autoClose: false, end: info.size - 1 }), res).catch((error) => {
			if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error
		})
	} finally {
		await handle.close()
	}
}

/** Answers with text made for this visitor. */
export async function sendJson(req: IncomingMessage, res: ServerResponse, text: string, cache = 'no-cache') {
	const headers = { 'Content-Type': 'application/json', 'Cache-Control': cache, Vary: 'Accept-Encoding' }
	if (text.length < 1000 || !accepts(req)) {
		res.writeHead(200, headers)
		return void res.end(text)
	}
	const data = await pack(text, { level: 5 })
	res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': data.length })
	res.end(data)
}

export function fail(res: ServerResponse, status: number, text = '') {
	res.writeHead(status)
	res.end(text)
}
