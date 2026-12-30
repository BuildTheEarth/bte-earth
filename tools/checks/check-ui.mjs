// Uses the dev server's page with fingers on a phone, and with a mouse and keyboard on a computer.
import assert from 'node:assert/strict'
import { chromium, devices } from 'playwright'
const base = process.env.URL ?? 'http://localhost:5173/'
const browser = await chromium.launch({
	args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
})
const { defaultBrowserType: _, ...phone } = devices['iPhone 14']
const open = async (options, hash, builds = false, lookup = 0) => {
	const context = await browser.newContext(options)
	if (!builds) await context.route('**/tiles/manifest.json', (r) => r.fulfill({ status: 404 }))
	await context.route('**/api/players', (r) =>
		r.fulfill({ json: { players: [{ name: 'Kaat', skin: '', lon: 4.3528, lat: 50.8485, height: 60 }] } }),
	)
	await context.route('**/api/warps', (r) => r.fulfill({ json: { warps: [] } }))
	await context.route('**/api/showcase', (r) =>
		r.fulfill({
			json: {
				results: [{ kind: 'claim', name: 'Town hall', detail: 'Uccle', lon: 4.3375, lat: 50.789, size: 100 }],
			},
		}),
	)
	if (lookup)
		await context.route('**/api/place*', async (r) => {
			await new Promise((resolve) => setTimeout(resolve, lookup))
			await r.continue()
		})
	const page = await context.newPage()
	page.on('pageerror', (e) => {
		throw e
	})
	await page.goto(base + hash)
	await page.waitForFunction(() => window.bteEarth, null, { timeout: 30_000 })
	return page
}
const until = async (page, what, test, seconds = 20) => {
	for (const end = Date.now() + seconds * 1000; ;) {
		if (await test()) return console.log('ok:', what)
		if (Date.now() > end) throw new Error(`Not true in time: ${what}`)
		await page.waitForTimeout(150)
	}
}
const camera = (page) =>
	page.evaluate(() => {
		const { camera: c } = window.bteEarth.viewer
		const p = c.positionCartographic
		return {
			lon: p.longitude * 57.29578,
			lat: p.latitude * 57.29578,
			height: p.height,
			heading: c.heading * 57.29578,
			pitch: c.pitch * 57.29578,
		}
	})
/** The camera stays out of the ground and walls, but can go wherever there is room. */
const ground = async () => {
	const page = await open({ viewport: { width: 400, height: 400 } }, '#4.3525,50.8450,150,0,-60/', true)
	await until(
		page,
		'ground: the blocks are there',
		() => page.evaluate(() => bteEarth.world.waiting() === 0 && bteEarth.world.items.size > 0),
		60,
	)
	const solid = () => page.evaluate(() => bteEarth.world.solidAt(bteEarth.viewer.camera.positionCartographic) ?? null)
	const place = (page) =>
		page.evaluate(() => {
			const { camera } = bteEarth.viewer
			const p = camera.positionCartographic
			return { height: p.height, top: bteEarth.world.getHeight(p) }
		})
	const { top } = await place(page)
	await page.evaluate((h) => bteEarth.goTo([4.3525, 50.845, h, 0, -60], 0), top - 8)
	await until(page, 'ground: comes up from inside it', async () => {
		const p = await place(page)
		return p.height > top + 1 && p.height < top + 3
	})
	await page.evaluate((h) => bteEarth.goTo([4.3525, 50.845, h, 0, -90], 0), top + 60)
	await page.waitForTimeout(500)
	await page.mouse.move(200, 250)
	for (let i = 0; i < 25; i++) await page.mouse.wheel(0, -500)
	await page.waitForTimeout(1500)
	assert.equal(await solid(), null)
	console.log('ok: ground: zooming in stops above it')
	// straight ahead at the height of a person, in three directions, until something is in the way
	const walked = await page.evaluate(async () => {
		const {
			viewer: { camera, scene },
			world,
		} = bteEarth
		const results = []
		const frame = () =>
			new Promise((done) => {
				const stop = scene.postRender.addEventListener(() => {
					stop()
					done()
				})
			})
		for (let turn = 0; turn < 3; turn++) {
			const from = camera.positionCartographic
			bteEarth.goTo(
				[(from.longitude * 180) / Math.PI, (from.latitude * 180) / Math.PI, from.height, turn * 120, 0],
				0,
			)
			let inside = 0
			for (let i = 0; i < 9; i++) {
				camera.moveForward(8)
				await frame()
				const end = world.solidAt(camera.positionCartographic)
				if (typeof end === 'number') inside = Math.max(inside, end - camera.positionCartographic.height)
			}
			results.push(inside)
		}
		return results
	})
	assert.ok(
		walked.every((depth) => depth < 1),
		`was this many metres inside something: ${walked}`,
	)
	console.log('ok: ground: walls and hills are in the way')
}

const marker = (page) =>
	page.evaluate(() => {
		const { card, viewer } = window.bteEarth
		const at = viewer.scene.cartesianToCanvasCoordinates(card.position)
		return at && { x: at.x, y: at.y, top: card.coversFrom }
	})
/** Buttons that a finger would miss, and anything wider than the screen. */
const cramped = (page) =>
	page.evaluate(() =>
		[...document.querySelectorAll('button, input')]
			.filter((b) => b.checkVisibility())
			.map((b) => [b, b.getBoundingClientRect()])
			.filter(([, r]) => r.height < 42 || r.width < 42)
			.map(([b]) => b.ariaLabel || b.textContent)
			.concat(document.documentElement.scrollWidth > innerWidth ? ['page too wide'] : []),
	)

const fingers = async () => {
	const page = await open(phone, '#4.3528,50.8435,500,0,-38/players')
	const card = page.locator('#place')
	const controls = page.locator('#controls')
	await page.waitForTimeout(1000)
	await page.touchscreen.tap(70, 260)
	await until(page, 'phone: a tap opens the sheet', () => card.isVisible())
	assert.deepEqual(await cramped(page), [])
	assert.equal(await controls.evaluate((e) => getComputedStyle(e).visibility), 'hidden')
	const swipe = async (distance) => {
		const box = await card.boundingBox()
		const touch = (type, y) =>
			card.locator('.handle').dispatchEvent(type, {
				pointerId: 1,
				pointerType: 'touch',
				isPrimary: true,
				bubbles: true,
				clientX: 200,
				clientY: y,
			})
		await card.evaluate((e) => (e.setPointerCapture = () => {})) // made-up touches cannot be captured
		await touch('pointerdown', box.y + 10)
		await touch('pointermove', box.y + 10 + distance)
		await touch('pointerup', box.y + 10 + distance)
	}
	await swipe(30)
	assert.equal(await card.isVisible(), true)
	await swipe(160)
	assert.equal(await card.isVisible(), false)
	console.log('ok: phone: swiping the sheet down closes it, a small move does not')
	assert.deepEqual(await cramped(page), [])
	await page.waitForTimeout(1000)
	await page.touchscreen.tap(80, 440)
	await until(page, 'phone: a tapped place low on the screen moves above the sheet', async () => {
		const m = await marker(page)
		return (await card.isVisible()) && m.y < m.top - 15
	})
	await card.getByRole('button', { name: 'Close' }).tap()
	await page.getByRole('combobox').tap()
	await page.getByRole('combobox').fill('gent')
	await page.locator('#results li').first().tap()
	await until(page, 'phone: search flies to the place and shows it above the sheet', async () => {
		const m = await marker(page)
		const c = await camera(page)
		return Math.abs(c.lon - 3.72) < 0.05 && m && m.y < m.top
	})
	await page.setViewportSize({ width: 320, height: 568 })
	assert.deepEqual(await cramped(page), [])
	await card.getByRole('button', { name: 'Close' }).tap()
	assert.deepEqual(await cramped(page), [])
	await page.getByRole('button', { name: 'Layers', exact: true }).tap()
	assert.equal(await page.getByRole('switch').count(), 6)
	assert.deepEqual(await cramped(page), [])
	const box = await page.locator('#layers').boundingBox()
	assert.ok(box.x >= 0 && box.x + box.width <= 320)
	console.log('ok: phone: everything fits a small phone and is large enough for fingers')
}

const mouse = async () => {
	const page = await open({ viewport: { width: 1000, height: 640 } }, '')
	await until(
		page,
		'computer: opens on the whole planet with a random build to explore',
		async () => (await camera(page)).height > 1e7 && (await page.locator('#places').isVisible()),
	)
	const layers = page.getByRole('button', { name: 'Layers', exact: true })
	const roads = page.getByRole('switch', { name: /Roads/ })
	await until(page, 'computer: the planet has names of countries', () =>
		page.evaluate(() => bteEarth.names.visible().length > 5),
	)
	await layers.click()
	assert.equal(await roads.getAttribute('aria-checked'), 'true')
	const borders = page.getByRole('switch', { name: /Places and borders/ })
	assert.equal(await borders.getAttribute('aria-checked'), 'true')
	await until(page, 'computer: borders appear', () =>
		page.evaluate(() => [...bteEarth.borders.squares.values()].some((s) => s.lines?.length && s.strength === 1)),
	)
	await borders.click()
	await until(page, 'computer: borders disappear', () =>
		page.evaluate(() => [...bteEarth.borders.squares.values()].every((s) => !s.strength)),
	)
	assert.doesNotMatch(page.url(), /borders/)
	await roads.click()
	assert.equal(await roads.getAttribute('aria-checked'), 'false')
	assert.doesNotMatch(page.url(), /roads/)
	await page.keyboard.press('Escape')
	assert.equal(await roads.isVisible(), false)
	await layers.click()
	await page.mouse.click(700, 100)
	assert.equal(await roads.isVisible(), false)
	console.log('ok: computer: the layers sheet switches layers and closes with Escape or a click on the map')
	await page.keyboard.press('Escape')
	await page.keyboard.press('/')
	await page.keyboard.type('22')
	assert.equal(await page.getByRole('combobox').inputValue(), '22')
	await page.keyboard.press('Escape')
	await page.keyboard.press('Escape')
	await page.getByRole('button', { name: 'Random build' }).click()
	await until(
		page,
		'computer: a random build opens, and the button stays',
		async () =>
			(await camera(page)).height < 400 &&
			(await page.locator('#place').isVisible()) &&
			(await page.getByRole('button', { name: 'Random build' }).isVisible()),
	)
	const button = (name) => page.locator('#controls').getByRole('button', { name })
	const before = await camera(page)
	await button('Zoom in').click()
	await until(page, 'computer: zooms in', async () => (await camera(page)).height < before.height - 30)
	await page.waitForTimeout(600)
	await button('Look straight down').click()
	await until(page, 'computer: looks straight down', async () => (await camera(page)).pitch < -85)
	await page.waitForTimeout(600)
	await button('Look from the side').click()
	await until(page, 'computer: looks from the side', async () => Math.abs((await camera(page)).pitch + 35) < 3)
	await page.evaluate(() => {
		const { camera: c } = window.bteEarth.viewer
		c.setView({ orientation: { heading: 1.5, pitch: c.pitch, roll: 0 } })
	})
	await button('Turn north up').click()
	await until(page, 'computer: turns north up', async () => {
		const h = (await camera(page)).heading
		return h < 1 || h > 359
	})
	await page.getByRole('button', { name: 'show the whole planet' }).click()
	await until(page, 'computer: goes back to the planet', async () => (await camera(page)).height > 1e7)
}

const shared = async () => {
	const page = await open(phone, '#4.3525,50.8435,330,0,-32/players/50.8474,4.3528', true, 4000)
	const join = page.locator('#place h3', { hasText: 'Join' })
	await until(page, 'phone: the team is found', () => join.isVisible(), 40)
	await until(page, 'phone: a shared place ends up above the sheet, also when the sheet grows late', async () => {
		const m = await marker(page)
		return m && m.y > 70 && m.y < m.top - 15
	})
	await page.waitForTimeout(1500)
	const { height } = await camera(page)
	assert.ok(height > 250 && height < 450, `height ${height}`)
}

const loading = async () => {
	const page = await open({ viewport: { width: 500, height: 400 } }, '#4.3375,50.7865,320,0,-35/', true)
	const bar = page.locator('#loading')
	await until(page, 'the bar shows loading', () => bar.isVisible())
	await until(
		page,
		'the bar goes away when everything is loaded',
		async () => !(await bar.isVisible()) && (await page.evaluate(() => window.bteEarth.world.waiting() === 0)),
		60,
	)
	await until(page, 'all blocks have their own shape after the change of detail', () =>
		page.evaluate(
			() => !bteEarth.world.changes.size && [...bteEarth.world.items.values()].every((d) => d.item.grow.z === 1),
		),
	)
}

const roads = async () => {
	const page = await open({ viewport: { width: 600, height: 400 } }, '#3.7215,51.0505,500,0,-60/', true)
	const roads = page.getByRole('switch', { name: /Roads/ })
	await until(
		page,
		'roads: the ground is there',
		() => page.evaluate(() => bteEarth.world.waiting() === 0 && bteEarth.world.items.size > 0),
		40,
	)
	await page.getByRole('button', { name: 'Layers', exact: true }).click()
	await roads.click()
	await until(page, 'roads: painted on ground that was there before', () =>
		page.evaluate(() =>
			[...bteEarth.world.items.values()].some((d) => d.item.tile.roads?.texture && d.item.road === 1),
		),
	)
	await until(page, 'roads: streets have their names', () =>
		page.evaluate(
			() =>
				['Onderbergen', 'Voldersstraat', 'Veldstraat', 'Korenmarkt'].filter((n) =>
					bteEarth.names.visible().includes(n),
				).length > 1,
		),
	)
	await roads.click()
	await until(page, 'roads: gone again', () =>
		page.evaluate(
			() => !bteEarth.names.visible().length && [...bteEarth.world.items.values()].every((d) => !d.item.road),
		),
	)
}

const towns = async () => {
	const page = await open({ viewport: { width: 800, height: 520 } }, '#3.9,51.0,30000,0,-90')
	await until(
		page,
		'towns: they have their names',
		() =>
			page.evaluate(
				() =>
					['Wetteren', 'Zele', 'Merelbeke', 'Lochristi', 'Laarne', 'Aalst', 'Lokeren', 'Lede'].filter((n) =>
						bteEarth.names.visible().includes(n),
					).length > 3,
			),
		40,
	)
	await until(
		page,
		'towns: and their borders',
		() =>
			page.evaluate(() =>
				[...bteEarth.borders.squares.values()].some((s) => s.z === 11 && s.lines?.length && s.strength === 1),
			),
		40,
	)
	await page.getByRole('button', { name: 'Layers', exact: true }).click()
	await page.getByRole('switch', { name: /Places and borders/ }).click()
	await until(page, 'towns: names and borders are switched off together', () =>
		page.evaluate(
			() =>
				!bteEarth.names.visible().includes('Wetteren') &&
				[...bteEarth.borders.squares.values()].every((s) => !s.strength),
		),
	)
}

/** The planet stays upright with the poles out of sight, and does not become a dot. */
const planet = async () => {
	const page = await open({ viewport: { width: 400, height: 400 } }, '#10,30,13000000,0,-90/')
	const highest = await page.evaluate(() => bteEarth.viewer.scene.screenSpaceCameraController.maximumZoomDistance)
	await until(
		page,
		'planet: clouds from far away, whatever the link says',
		() => page.evaluate(() => bteEarth.clouds.strength === 1),
		40,
	)
	for (let i = 0; i < 3; i++) {
		await page.mouse.move(180, 160)
		await page.mouse.down()
		await page.mouse.move(180, 300, { steps: 3 })
		await page.mouse.up()
	}
	await until(page, 'planet: springs back from the pole, still upright', async () => {
		const c = await camera(page)
		return c.lat > 32 && c.lat < 41 && Math.abs(Math.sin(c.heading / 57.29578)) < 0.02
	})
	for (let i = 0; i < 8; i++) await page.mouse.wheel(0, 900)
	await page.waitForTimeout(1500)
	await until(page, 'planet: keeps its size', async () => (await camera(page)).height < highest * 1.01)
	await page.evaluate(() => bteEarth.goTo([20, 78, 60_000, 0, -90], 0))
	await until(
		page,
		'planet: the far north can be seen from close by, without clouds',
		async () =>
			Math.abs((await camera(page)).lat - 78) < 0.01 &&
			(await page.evaluate(() => bteEarth.clouds.strength === 0)),
	)
	const sources = page.locator('#sources')
	await page.getByRole('button', { name: 'Map data' }).click()
	assert.match(await sources.textContent(), /OpenStreetMap contributors.*GeoNames.*ESA WorldCover/)
	await page.keyboard.press('Escape')
	assert.equal(await sources.isVisible(), false)
	console.log('ok: planet: the sources can be read')
}

/** There is something below every spot, also where a world ends in the middle of a tile. Only says much for a world with missing chunks; AT is a place at its edge. */
const gaps = async () => {
	const [lon, lat] = (process.env.AT ?? '4.3525,50.8450').split(',').map(Number)
	const page = await open({ viewport: { width: 400, height: 400 } }, `#${lon},${lat},350,0,-90/`, true)
	await until(
		page,
		'gaps: the blocks are there',
		() => page.evaluate(() => bteEarth.world.waiting() === 0 && bteEarth.world.items.size > 0),
		60,
	)
	const empty = await page.evaluate(
		([lon, lat]) => {
			const { viewer, world } = bteEarth
			const Cartographic = viewer.camera.positionCartographic.constructor
			const found = []
			for (let i = -15; i <= 15; i++)
				for (let j = -15; j <= 15; j++) {
					const at = [lon + i * 1e-4, lat + j * 6e-5]
					if (world.getHeight(Cartographic.fromDegrees(...at)) === undefined)
						found.push(at.map((v) => v.toFixed(4)).join())
				}
			return found
		},
		[lon, lat],
	)
	assert.equal(empty.length, 0, `nothing at ${empty.length} of 961 spots, such as ${empty.slice(0, 5).join(' ')}`)
	console.log('ok: gaps: there is ground wherever nothing was generated')
}

/** The ground between the builds is a paper map, or natural terrain when that is switched on. */
const generated = async () => {
	const page = await open({ viewport: { width: 700, height: 500 } }, '#4.3525,50.8415,300,0,-60/plain', true)
	const note = page.locator('#place .made')
	const settled = () => page.evaluate(() => bteEarth.world.waiting() === 0 && bteEarth.world.items.size > 0)
	/** The textures of the ground on the screen. */
	const textures = () =>
		page.evaluate(() => {
			const found = new Set()
			const gl = bteEarth.viewer.scene.context._gl
			const reader = gl.createFramebuffer()
			const look = (n) => {
				if (n.gpu?.rects?.texture) {
					const { texture, count } = n.gpu.rects
					// only the graphics card has the faces
					const { width, height } = texture
					const r = new Uint32Array(width * height * 4)
					gl.bindFramebuffer(gl.FRAMEBUFFER, reader)
					gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture._texture, 0)
					gl.readPixels(0, 0, width, height, gl.RGBA_INTEGER, gl.UNSIGNED_INT, r)
					gl.bindFramebuffer(gl.FRAMEBUFFER, null)
					for (let i = 0; i < count; i++) found.add(r[i * 4 + 3] & 0xffff)
				}
				n.children?.forEach(look)
			}
			for (const c of bteEarth.world.cells.values()) if (c.kind === 'ground') look(c.root)
			return [...found].sort().join()
		})
	await until(page, 'generated: the ground is there', settled, 60)
	assert.equal(
		await page.evaluate(() => bteEarth.layers.find((l) => l.definition.id === 'terrain').enabled),
		false,
		'older links show the paper map',
	)
	const before = await textures()
	await page.evaluate(() => bteEarth.card.show({ lon: 4.3525, lat: 50.8415 }))
	await until(page, 'generated: selecting it tells that it is made up', async () =>
		/No build team/.test(await note.textContent({ timeout: 100 }).catch(() => '')),
	)
	await page.evaluate(() => bteEarth.card.show({ lon: 4.3525, lat: 50.848 }))
	await page.waitForTimeout(1500)
	assert.equal(await note.count(), 0, 'real chunks are not called made up')
	await page.keyboard.press('Escape')
	const pictures = () =>
		page.evaluate(() => {
			const all = bteEarth.viewer.imageryLayers
			return Array.from({ length: all.length }, (_, i) => all.get(i))
				.filter((l) => l.show && l.imageryProvider.style)
				.map((l) => l.imageryProvider.style)
				.join()
		})
	assert.equal(await pictures(), 'paper')
	const back = await page.evaluate(() => bteEarth.viewer.camera.positionCartographic.height)
	await page.evaluate(() => bteEarth.goTo([4.3525, 50.8415, 12e6, 0, -90], 0))
	await until(page, 'generated: natural colours from space', async () => (await pictures()) === 'natural', 60)
	await page.evaluate((height) => bteEarth.goTo([4.3525, 50.8415, height, 0, -60], 0), back)
	await until(
		page,
		'generated: a paper map from close by',
		async () => (await pictures()) === 'paper' && (await settled()),
		60,
	)
	await page.getByRole('button', { name: 'Layers', exact: true }).click()
	await page.getByRole('switch', { name: /Generated terrain/ }).click()
	assert.match(page.url(), /terrain/)
	await until(
		page,
		'generated: grass and other blocks when switched on',
		async () =>
			(await settled()) &&
			(await pictures()) === 'natural' &&
			(await textures()).split(',').length > before.split(',').length + 2,
		60,
	)
	await page.reload()
	await page.waitForFunction(() => window.bteEarth)
	await until(
		page,
		'generated: the link remembers it',
		async () => (await settled()) && (await pictures()) === 'natural' && (await textures()).split(',').length > 3,
		60,
	)
}

/** Seen from above, the edges of the screen are as sharp as the middle, at any height. */
const even = async () => {
	const page = await open({ viewport: { width: 1000, height: 640 } }, '#4.352,50.846,900,0,-90/', true)
	await page.evaluate(() => {
		bteEarth.quality.adapt = false
		bteEarth.world.setDetail(4)
	})
	for (const height of [900, 930, 960]) {
		await page.evaluate((h) => bteEarth.goTo([4.352, 50.846, h, 0, -90], 0), height)
		await until(
			page,
			`even: one level of detail from ${height} m`,
			() =>
				page.evaluate(() => {
					const levels = new Set(
						[...bteEarth.world.items.values()]
							.filter(({ on }) => on.cell.kind === 'build' && on.level < 4)
							.map(({ item }) => item.tile.square.level),
					)
					return bteEarth.world.waiting() === 0 && levels.size === 1
				}),
			60,
		)
	}
}

const jobs = { generated, even, gaps, planet, fingers, shared, mouse, loading, roads, towns, ground }
const chosen = process.argv.slice(2)
try {
	await Promise.all((chosen.length ? chosen : Object.keys(jobs)).map((name) => jobs[name]()))
} finally {
	await browser.close()
}
