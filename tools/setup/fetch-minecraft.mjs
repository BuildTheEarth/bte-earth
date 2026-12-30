// Downloads the official Minecraft client, whose textures and block models the map uses.
// The file stays on this machine; never add it to the repository.
// Usage: node fetch-minecraft.mjs --accept-eula [VERSION]
import fs from 'node:fs'
import { createHash } from 'node:crypto'

const args = process.argv.slice(2)
const version = args.find((a) => !a.startsWith('--')) ?? '26.3'
if (!args.includes('--accept-eula')) {
	console.error('Read https://www.minecraft.net/eula and add --accept-eula if you accept it.')
	process.exit(2)
}
const json = async (url) => (await fetch(url)).json()
const entry = (await json('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json')).versions.find(
	(v) => v.id === version,
)
if (!entry) throw new Error(`Unknown version ${version}`)
const { client } = (await json(entry.url)).downloads
const data = Buffer.from(await (await fetch(client.url)).arrayBuffer())
if (createHash('sha1').update(data).digest('hex') !== client.sha1) throw new Error('The download is damaged')
const file = new URL(`../../data/minecraft/client-${version}.jar`, import.meta.url)
fs.mkdirSync(new URL('.', file), { recursive: true })
fs.writeFileSync(file, data)
console.log(`${file.pathname.split('/').pop()} (${(data.length / 1e6).toFixed(1)} MB)`)
