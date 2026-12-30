// Uses search and place links in the dev server's page like a visitor would. Needs the towns, team areas and the BTE API.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
const base = process.env.URL ?? 'http://localhost:5173/'
const browser = await chromium.launch({
	args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
})
try {
	const context = await browser.newContext({
		viewport: { width: 900, height: 600 },
		permissions: ['clipboard-read', 'clipboard-write'],
	})
	await context.route('**/tiles/manifest.json', (r) => r.fulfill({ status: 404 })) // faster, and none of this needs the world
	const open = async (hash) => {
		const page = await context.newPage()
		page.on('pageerror', (e) => {
			throw e
		})
		await page.goto(base + hash)
		await page.waitForFunction(() => window.bteEarth, null, { timeout: 30_000 })
		return page
	}
	const camera = (page) =>
		page.evaluate(() => {
			const p = window.bteEarth.viewer.camera.positionCartographic
			return { lon: (p.longitude * 180) / Math.PI, lat: (p.latitude * 180) / Math.PI, height: p.height }
		})
	const near = (a, b, by) => Math.abs(a - b) < by
	const until = async (page, what, test, seconds = 20) => {
		for (const end = Date.now() + seconds * 1000; ;) {
			if (await test()) return console.log('ok:', what)
			if (Date.now() > end) throw new Error(`Not true in time: ${what}; ${JSON.stringify(await camera(page))}`)
			await page.waitForTimeout(150)
		}
	}
	const clipboard = (page) => page.evaluate(() => navigator.clipboard.readText())

	const search = (async () => {
		const page = await open('#4.35,50.847,500,0,-50/')
		const box = page.getByRole('combobox')
		const card = page.locator('#place')
		const results = page.locator('#results li')
		await box.fill('La Paz')
		await until(page, 'typing shows results', async () =>
			/^La Paz/.test(
				await results
					.first()
					.textContent()
					.catch(() => ''),
			),
		)
		await box.press('ArrowDown')
		assert.equal(await results.nth(1).getAttribute('aria-selected'), 'true')
		await box.press('ArrowUp')
		const wanted = await results.first().textContent()
		assert.match(wanted, /Bolivia/)
		await box.press('Enter')
		await until(page, 'Enter flies there, above ground that is 3,600 m high', async () => {
			const c = await camera(page)
			return near(c.lat, -16.5, 0.1) && near(c.lon, -68.15, 0.1) && c.height > 4000 && c.height < 9000
		})
		await until(
			page,
			'the card shows the team',
			async () => /Bolivia/.test(await card.textContent()) && /bteconosur\.com/.test(await card.textContent()),
		)

		await box.fill('buckingham palace')
		await box.press('Enter') // before any result is shown
		await until(
			page,
			'pressing Enter quickly works, and a claim is found',
			async () =>
				near((await camera(page)).lat, 51.5, 0.02) &&
				/Buckingham Palace/.test(await card.locator('h2').textContent()) &&
				/btuk\.org/.test(await card.textContent()),
		)
		await box.fill('belgi')
		await until(page, 'countries are suggested', async () =>
			/^Belgium/.test(
				await results
					.first()
					.textContent()
					.catch(() => ''),
			),
		)
		await box.press('Enter')
		await until(
			page,
			'a country gets its outline, and all of it can be seen',
			async () => {
				const c = await camera(page)
				return (
					c.height > 250_000 &&
					c.height < 900_000 &&
					(await page.evaluate(() => bteEarth.outline.shown?.osm === 'R52411' && bteEarth.outline.ready))
				)
			},
			40,
		)
		assert.match(await card.textContent(), /Country/)
		assert.match(page.url(), /,R52411$/)
		const areaLink = page.url()
		await page.locator('#clear').click()
		await until(page, 'earlier searches come back', async () =>
			/^Belgium/.test(
				await results
					.first()
					.textContent()
					.catch(() => ''),
			),
		)
		await box.press('Escape')
		await card.locator('.close').click()
		await until(page, 'closing the card removes the outline', () => page.evaluate(() => !bteEarth.outline.shown))
		const again = await open(areaLink.slice(areaLink.indexOf('#')))
		await until(
			again,
			'a shared link selects the area again',
			async () =>
				/Belgium/.test(await again.locator('#place').textContent()) &&
				(await again.evaluate(() => bteEarth.outline.shown?.osm === 'R52411')),
			40,
		)
		await again.close()
		await box.fill('veldstraat gent')
		await until(page, 'streets can be searched', () => page.locator('#results .more').isVisible())
		await page.locator('#results .more').click()
		await until(page, 'and are found', async () => {
			const c = await camera(page)
			return (
				(near(c.lat, 51.05, 0.03) && near(c.lon, 3.72, 0.03)) ||
				(/Veldstraat/.test(
					await results
						.first()
						.textContent()
						.catch(() => ''),
				) &&
					/Ghent|Gent/.test(await results.first().textContent()))
			)
		})
		await box.fill('/tpll 35.6586 139.7454')
		await results.first().click()
		await until(page, 'coordinates copied from the game work', async () =>
			near((await camera(page)).lon, 139.7454, 0.01),
		)
		await card.getByRole('button', { name: 'Copy teleport command' }).click()
		assert.equal(await clipboard(page), '/tpll 35.658600 139.745400')
		await box.fill('qwxzqwxz')
		await until(page, 'finding nothing is explained', async () => {
			if (await page.locator('#results .more').isVisible()) await box.press('Enter')
			return /Nothing found/.test(await page.locator('#search-note').textContent())
		})
		await page.route('**/api/search*', (r) => r.fulfill({ status: 502 }))
		await box.fill('paris')
		await until(page, 'a failed search is explained', async () =>
			/not available/.test(await page.locator('#search-note').textContent()),
		)
		await page.unroute('**/api/search*')
		await page.route('**/api/search*', (r) =>
			r.fulfill({
				json: {
					results: [
						{
							kind: 'claim',
							name: '<img src=x onerror=alert(1)>',
							detail: '<b>',
							lon: 0,
							lat: 0,
							size: 100,
						},
					],
				},
			}),
		)
		await box.fill('html')
		await until(
			page,
			'names are never read as HTML',
			async () =>
				/<img src=x/.test(
					await results
						.first()
						.textContent()
						.catch(() => ''),
				) && (await page.locator('#results img, #results b').count()) === 0,
		)
	})()

	const links = (async () => {
		const page = await open('#4.36,50.85,800,0,-90/')
		const card = page.locator('#place')
		await page.waitForTimeout(4000)
		await page.mouse.click(450, 300)
		await until(page, 'a click selects the place under the mouse', async () => {
			const p = await page.evaluate(() => window.bteEarth.card.place)
			return p && near(p.lat, 50.85, 0.0001) && near(p.lon, 4.36, 0.0001)
		})
		await until(
			page,
			'the card shows the right server',
			async () =>
				/Benelux/.test(await card.textContent()) && /bnlx\.buildtheearth\.net/.test(await card.textContent()),
		)
		await card.getByRole('button', { name: 'Copy server address' }).click()
		assert.equal(await clipboard(page), 'bnlx.buildtheearth.net')
		await card.getByRole('button', { name: 'Copy link' }).click()
		const link = await clipboard(page)
		assert.match(link, /\/50\.85\d*,4\.3[56]\d*$/)
		await page.keyboard.press('Escape')
		assert.equal(await card.isVisible(), false)
		assert.doesNotMatch(page.url(), /50\.85\d*,4\.3[56]\d*$/)
		const other = await open(link.slice(link.indexOf('#')))
		await until(other, 'a shared link opens the same place', async () =>
			/Benelux/.test(await other.locator('#place').textContent()),
		)
		await other.route('**/api/place*', (r) => r.fulfill({ status: 502 }))
		await other.mouse.click(500, 400)
		await until(
			other,
			'without the lookup the teleport command is still there',
			async () =>
				/could not be looked up/.test(await other.locator('#place').textContent()) &&
				/\/tpll/.test(await other.locator('#place').textContent()),
		)
	})()
	await Promise.all([search, links])
} finally {
	await browser.close()
}
