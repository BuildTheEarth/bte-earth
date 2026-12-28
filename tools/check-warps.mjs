// Shows made-up warps in the page and checks their signs, dots, card, search, shared links and switch.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const {chromium} = createRequire(import.meta.url)('playwright');
const base = process.env.URL ?? 'http://localhost:5173/', shots = process.env.SHOTS;
const browser = await chromium.launch({args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']});
const warp = (name, lon, lat, height = 60) => ({name, source: 'essentials', command: `/warp ${name}`, lon, lat, height});
const warps = [warp('Grand_Place', 4.3525, 50.8467), warp('<b>Bold</b>', 4.3560, 50.8467), warp('Far_away', -175, -50), ...Array.from({length: 40}, (_, i) => warp(`Crowd_${i}`, 4.3575 + i % 8 * 3e-5, 50.8485 + (i >> 3) * 2e-5))];
const open = async hash => {
  const page = await browser.newPage({viewport: {width: 900, height: 600}});
  page.on('pageerror', e => { throw e; });
  await page.route('**/tiles/manifest.json', r => r.fulfill({status: 404})); // warps must work without the world
  await page.route('**/api/warps', r => r.fulfill({json: {warps}}));
  await page.goto(base + hash);
  await page.waitForFunction(() => window.bteEarth, null, {timeout: 30_000});
  return page;
};
const until = async (page, what, test, seconds = 20) => {
  for (const end = Date.now() + seconds * 1000; ;) {
    if (await test()) return console.log('ok:', what);
    if (Date.now() > end) throw new Error(`Not true in time: ${what}`);
    await page.waitForTimeout(150);
  }
};
const visible = page => page.evaluate(() => bteEarth.names.visible());
const spot = (page, name) => page.evaluate(n => { const d = bteEarth.names.dots.find(d => d.label.name === n); return d && {x: d.x, y: d.y}; }, name);
const card = page => page.locator('#place');

const near = async () => {
  const page = await open('#4.3545,50.8475,900,0,-90/players'); // a link from before there were warps
  await until(page, 'warps have their names, without underscores and never as HTML', async () => { const v = await visible(page); return v.includes('Grand Place') && v.includes('<b>Bold</b>'); });
  assert.equal(await page.evaluate(() => bteEarth.names.dots.length), 42, 'every warp in view has at least a dot, and the one behind the planet has none');
  assert.ok((await visible(page)).filter(n => n.startsWith('Crowd')).length < 6, 'a crowd is not all signs');
  const {x, y} = await spot(page, 'Grand Place');
  await page.mouse.click(x, y);
  await until(page, 'a click opens the card with the command', async () => /Grand Place.*Warp.*\/warp Grand_Place/.test(await card(page).textContent()));
  assert.deepEqual(await page.evaluate(() => [bteEarth.names.marks, bteEarth.names.visible().includes('Grand Place')]), [true, true]);
  if (shots) await page.screenshot({path: `${shots}/warp-card.png`});
  const link = page.url();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => bteEarth.names.marks), false);
  const crowd = await spot(page, 'Crowd 20');
  await page.mouse.click(crowd.x, crowd.y);
  await until(page, 'a dot can be clicked', async () => /\/warp Crowd_/.test(await card(page).textContent()));
  const chosen = (await card(page).locator('h2').textContent()).trim();
  await until(page, 'a chosen warp in a crowd gets its sign', async () => (await visible(page)).includes(chosen));
  await page.keyboard.press('Escape');
  await page.getByRole('button', {name: 'Layers', exact: true}).click();
  if (shots) await page.screenshot({path: `${shots}/warp-layers.png`});
  await page.getByRole('switch', {name: /Warps/}).click();
  await until(page, 'warps can be switched off', async () => !(await visible(page)).includes('Grand Place') && !await spot(page, 'Grand Place'));
  assert.match(page.url(), /no-warps/);
  await page.close();
  const shared = await open(new URL(link).hash);
  await until(shared, 'a shared link opens the warp', async () => /\/warp Grand_Place/.test(await card(shared).textContent()));
  await shared.close();
};
const search = async () => {
  const page = await open('#10,36,13000000,0,-90'), input = page.locator('#search input');
  await page.route('**/api/search*', r => r.fulfill({json: {results: []}}));
  await input.fill('/warp grand_pl');
  await until(page, 'search finds warps', async () => /Grand Place.*Warp/.test(await page.locator('#results li').first().textContent().catch(() => '')));
  if (shots) await page.screenshot({path: `${shots}/warp-search.png`});
  await input.press('Enter');
  await until(page, 'and flies there', () => page.evaluate(() => bteEarth.viewer.camera.positionCartographic.height < 2000), 30);
  assert.match(await card(page).textContent(), /\/warp Grand_Place/);
  await page.close();
};
try {
  await Promise.all([near(), search()]);
} finally {
  await browser.close();
}
