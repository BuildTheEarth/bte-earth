// Shows the map on your own computer with one command. Steps that were done before are skipped.
//   node tools/dev/try.mjs --accept-eula          the generated test world
//   node tools/dev/try.mjs --accept-eula --live   your own Minecraft server, through the plugin; needs PostgreSQL, see docs/development.md
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
const at = (...p) => path.join(root, ...p)
const windows = process.platform === 'win32'
const live = process.argv.includes('--live')
const database = process.env.DATABASE_URL ?? 'jdbc:postgresql://127.0.0.1:5433/bte?user=bte&password=bte'
const stop = (text) => {
	console.error(`\n${text}`)
	process.exit(1)
}

const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 18) || (major === 23 && minor < 6))
	stop(`Node 22.18 or newer is needed; this is ${process.version}. Get it from https://nodejs.org`)
const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', windows ? 'java.exe' : 'java') : 'java'
const version = /version "(\d+)/.exec(spawnSync(java, ['-version'], { encoding: 'utf8' }).stderr ?? '')?.[1]
if (version !== '25')
	stop(
		`Java 25 is needed; ${version ? `this is Java ${version}` : 'no Java was found'}. Get it from https://adoptium.net and set JAVA_HOME to its folder.`,
	)
if (!process.argv.includes('--accept-eula') && !fs.existsSync(at('data/minecraft')))
	stop(
		'The blocks look like Minecraft because their textures come from the official client, which this downloads from Mojang.\nRead https://www.minecraft.net/eula and add --accept-eula if you agree.',
	)

function run(command, args, folder = root, shell = false) {
	const r = spawnSync(command, args, { cwd: folder, stdio: 'inherit', shell })
	if (r.status !== 0)
		stop(
			`That step failed${r.error ? `: ${r.error.message}` : ''}. Fix the problem above and run the same command again; finished steps are skipped.`,
		)
}
function step(title, done, work) {
	if (done()) return
	console.log(`\n== ${title}`)
	const start = Date.now()
	work()
	console.log(`   done in ${Math.round((Date.now() - start) / 1000)} s`)
}
/** Only true once a step has finished, so that an interrupted one starts over. */
const marker = (name) => at('data', `.done-${name}`)
const once = (name, title, work) =>
	step(
		title,
		() => fs.existsSync(marker(name)),
		() => {
			work()
			fs.writeFileSync(marker(name), '')
		},
	)
const program = (name, heap, args) => [
	`-Xmx${heap}`,
	'-Djava.awt.headless=true',
	'-cp',
	at(name === 'testworld' ? 'tools' : 'apps', name, 'build/install', name, 'lib', '*'),
	`net.buildtheearth.earth.${name}.Main`,
	...args,
]
const client = () =>
	at(
		'data/minecraft',
		fs.readdirSync(at('data/minecraft')).find((f) => /^client-.*\.jar$/.test(f)),
	)

fs.mkdirSync(at('data'), { recursive: true })
// again after an update that needs other packages
const wanted = fs.readFileSync(at('package-lock.json'), 'utf8')
const installed = at('node_modules/.installed')
step(
	'Installing packages',
	() => fs.existsSync(installed) && fs.readFileSync(installed, 'utf8') === wanted,
	() => {
		run('npm', ['ci', '--no-audit', '--no-fund'], root, true)
		fs.writeFileSync(installed, wanted)
	},
)
step(
	'Building the programs',
	() => false,
	() =>
		run(
			windows ? 'gradlew.bat' : './gradlew',
			['-q', ':testworld:installDist', ':converter:installDist', ':receiver:installDist', ':plugin:jar'],
			root,
			windows,
		),
)
once('minecraft', 'Downloading the Minecraft client', () =>
	run(process.execPath, [at('tools/setup/fetch-minecraft.mjs'), '--accept-eula']),
)
if (!live) {
	once('fixtures', 'Downloading map data for the test world', () =>
		run(process.execPath, [at('tools/dev/fetch-fixtures.mjs')]),
	)
	once('world', 'Building the test world', () =>
		run(java, program('testworld', '2g', ['data/fixtures', 'data/testworld'])),
	)
	once('tiles-6', 'Converting it for the map', () => {
		fs.rmSync(at('data/tiles'), { recursive: true, force: true }) // from an earlier version
		run(java, program('converter', '4g', ['data/testworld/world', 'data/tiles', client()]))
	})
}
for (const [file, script, title] of [
	['places.gz', 'build-places.ts', 'Preparing the town search'],
	[
		'landcover-overview.gz',
		'build-overview.ts',
		'Preparing the planet between the builds (about 5 minutes, only this once)',
	],
])
	step(
		title,
		() => fs.existsSync(at('data/cache', file)),
		() => run(process.execPath, [at('apps/api/src', script)]),
	)

step(
	'Building the page',
	() => false,
	() =>
		run(
			process.execPath,
			[at('node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'warn'],
			at('apps/frontend'),
		),
)

const running = []
function start(command, args, env = {}, folder = root) {
	const child = spawn(command, args, { cwd: folder, stdio: 'inherit', env: { ...process.env, ...env } })
	child.on(
		'exit',
		(code) => stopping || (console.error(`\nA program stopped (${code}). Stopping the rest.`), finish(1)),
	)
	running.push(child)
}
let stopping = false
function finish(code) {
	stopping = true
	for (const child of running) child.kill()
	process.exit(code)
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => finish(0))

const web = {
	TILES_DIR: at('data/tiles'),
	CACHE_DIR: at('data/cache'),
	AREAS_FILE: at('data/areas.geojson'),
	FRONTEND_DIR: at('apps/frontend/dist'),
	PORT: '5173',
	HOST: 'localhost',
	PROCESSES: '1',
}
if (live) {
	const env = {
		DATABASE_URL: database,
		ARCHIVE_DIR: at('data/try/archive'),
		TILES_DIR: at('data/try/tiles'),
		WORK_DIR: at('data/try/work'),
		HOST: '127.0.0.1',
		PORT: '8090',
	}
	for (const name of ['ARCHIVE_DIR', 'TILES_DIR', 'WORK_DIR']) fs.mkdirSync(env[name], { recursive: true })
	const tokenFile = at('data/try/token')
	// also shows whether the database can be reached; an existing token stays valid
	if (!fs.existsSync(tokenFile)) {
		const r = spawnSync(java, program('receiver', '512m', ['add-server', 'my-server']), {
			cwd: root,
			encoding: 'utf8',
			env: { ...process.env, ...env },
		})
		const token = /bte_[0-9a-f]+/.exec(r.stdout)?.[0]
		if (!token)
			stop(
				`${r.stderr}\nPostgreSQL cannot be used at ${database.replace(/password=[^&]*/, 'password=...')}. docs/development.md shows how to start it.`,
			)
		fs.writeFileSync(tokenFile, token)
	}
	start(java, program('receiver', '1g', []), env)
	start(java, program('converter', '4g', ['serve', client()]), env)
	Object.assign(web, { TILES_DIR: env.TILES_DIR, PLAYERS_URL: 'http://127.0.0.1:8090/v1/players' })
	console.log(`
== Your Minecraft server
1. Copy ${at('apps/plugin/build/libs/BteEarth.jar')} to its plugins folder and start it once.
2. Put this in plugins/BteEarth/config.yml. The x and z move an ordinary world to Brussels; use 0 for a BTE world.

url: "http://127.0.0.1:8090"
token: "${fs.readFileSync(tokenFile, 'utf8')}"
worlds:
  world:
    x: 3072512
    y: 0
    z: -5227008
interval: 10

3. Run "bteearth reload", then "save-all" whenever you want the map to see your changes.
4. Open http://localhost:5173/#4.3437,50.8385,900,0,-40 for the world's block 0, 0.`)
} else
	console.log(
		'\n== Open http://localhost:5173/#4.3530,50.8435,330,0,-28 for the test city in Brussels. Ctrl+C stops the map.',
	)
start(process.execPath, [at('apps/api/src/server.ts')], web)
