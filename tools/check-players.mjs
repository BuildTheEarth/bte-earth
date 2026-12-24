// Shows a made-up player list in the dev server's page and checks moving, clicking, hiding and forgetting.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const {chromium} = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']});
try {
  const page = await browser.newPage({viewport: {width: 640, height: 480}});
  const near = {name: '<b>Near</b>', skin: '', lon: 4.35, lat: 50.85, height: 100}, far = {name: 'Far', skin: '', lon: -175, lat: -50, height: 10};
  let players = [near, far], broken = false;
  await page.route('**/tiles/manifest.json', r => r.fulfill({status: 404})); // players must work without the world
  await page.route('**/api/players', r => broken ? r.fulfill({status: 502}) : r.fulfill({json: {players}}));
  await page.goto(`${process.env.URL ?? 'http://localhost:5173/'}#4.35,50.847,500,0,-50/players`);
  const layer = page.locator('#layers [data-layer=players]');
  const state = () => page.evaluate(() => Object.fromEntries([...window.bteEarth.players.markers].map(([n, m]) => [n, {shown: m.face.show, lon: m.to && m.lon, screen: m.face.computeScreenSpacePosition(window.bteEarth.viewer.scene)}])));
  const until = async (what, test, seconds = 15) => {
    for (const end = Date.now() + seconds * 1000; ;) {
      if (await test()) return console.log('ok:', what);
      if (Date.now() > end) throw new Error(`Not true in time: ${what}`);
      await page.waitForTimeout(200);
    }
  };
  await page.waitForFunction(() => window.bteEarth, null, {timeout: 30_000});
  await until('both players are known, the one behind the planet is not drawn', async () => {
    const s = await state();
    return s[near.name]?.shown === true && s.Far?.shown === false;
  });
  await page.getByRole('button', {name: 'Layers'}).click();
  assert.match(await layer.textContent(), /2 online/);
  players = [{...near, lon: 4.3505}];
  await until('a move arrives and the other player is gone', async () => {
    const s = await state();
    return !s.Far && s[near.name].lon === 4.3505;
  });
  await page.waitForTimeout(4000);
  const {screen} = (await state())[near.name], height = () => page.evaluate(() => window.bteEarth.viewer.camera.positionCartographic.height);
  await page.keyboard.press('Escape'); // the sheet would cover the player
  await page.mouse.click(screen.x, screen.y - 15);
  await until('a click flies to the player', async () => Math.abs(await height() - 151.6) < 1);
  await page.getByRole('button', {name: 'Layers'}).click();
  await layer.click();
  assert.deepEqual(await state(), {});
  assert.equal(await layer.getAttribute('aria-checked'), 'false');
  await layer.click();
  await until('switching the layer off and on works', async () => (await state())[near.name]);
  broken = true;
  await until('players disappear when their positions are outdated', async () => Object.keys(await state()).length === 0, 32);
} finally {
  await browser.close();
}
