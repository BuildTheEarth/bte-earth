// Usage: node screenshot.mjs OUT.png "#lon,lat,height,heading,pitch/layers" [WIDTH HEIGHT]
import {createRequire} from 'node:module';
const {chromium} = createRequire(import.meta.url)('playwright');
const [out, hash, width = 1280, height = 720] = process.argv.slice(2);
const browser = await chromium.launch({args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']});
const page = await browser.newPage({viewport: {width: +width, height: +height}});
page.on('console', m => ['error', 'warning'].includes(m.type()) && console.log(m.type(), m.text().slice(0, 600)));
page.on('pageerror', e => console.log('page error', e.message));
await page.goto(`${process.env.URL ?? 'http://localhost:5173/'}${hash}`);
await page.waitForFunction(() => window.bteEarth, null, {timeout: 30_000});
await page.evaluate(() => window.bteEarth.quality.adapt = false); // software rendering is slow, but should show full detail
const start = Date.now();
await page.waitForFunction(() => {
  const {viewer, world} = window.bteEarth;
  const ready = viewer.imageryLayers.length > 0 && viewer.scene.globe.tilesLoaded && [...world.cells.values()].every(c => c.tileset.tilesLoaded);
  window.quiet = ready ? (window.quiet ?? 0) + 1 : 0;
  return window.quiet > 6;
}, null, {timeout: 45_000, polling: 400}).catch(() => console.log('not fully loaded after 45 s'));
await page.waitForTimeout(1500);
console.log(`loaded in ${((Date.now() - start) / 1000).toFixed(1)} s`, await page.locator('#status').textContent());
console.log(await page.evaluate(() => {
  let triangles = 0, tiles = 0, bytes = 0;
  for (const {tileset} of window.bteEarth.world.cells.values()) {
    triangles += tileset.statistics.numberOfTrianglesSelected;
    tiles += tileset.statistics.selected;
    bytes += tileset.totalMemoryUsageInBytes;
  }
  return `${tiles} tiles, ${(triangles / 1e6).toFixed(2)} M triangles, ${(bytes / 1e6).toFixed(0)} MB graphics memory`;
}));
await page.screenshot({path: out});
await browser.close();
