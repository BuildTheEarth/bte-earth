// With all services and the fake server running: raises a tower while the map is open and times until it shows.
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
const require = createRequire(import.meta.url), {chromium} = require('playwright'), {BTE_PROJECTION} = require('bte-projection');
const root = fileURLToPath(new URL('..', import.meta.url)), out = process.argv[2] ?? `${root}data`;
const lon = 4.3530, lat = 50.8480, p = BTE_PROJECTION.fromGeo({lat, lon});
const edit = action => execFileSync(`${root}testworld/build/install/testworld/bin/testworld`, [action, `${root}data/testworld/world`, String(Math.floor(p.x)), String(Math.floor(p.y))], {stdio: 'ignore'});
const browser = await chromium.launch({args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']});
try {
  const page = await browser.newPage({viewport: {width: 560, height: 420}});
  await page.goto(`http://localhost:5173/#${lon},${lat - 0.0045},330,0,-28/`);
  await page.addStyleTag({content: '#panel, #status {display: none}'});
  await page.waitForFunction(() => window.bteEarth?.world.cells.size > 0, null, {timeout: 20_000});
  await page.waitForTimeout(14_000);
  await page.screenshot({path: `${out}/live-before.png`});
  const uris = () => page.evaluate(() => [...window.bteEarth.world.cells.values()].map(c => c.uri).sort().join());
  const before = await uris();
  edit('tower');
  const start = Date.now();
  while (await uris() === before) {
    if (Date.now() - start > 60_000) throw new Error('The change did not arrive');
    await page.waitForTimeout(250);
  }
  console.log(`change reached the open map after ${((Date.now() - start) / 1000).toFixed(1)} s`);
  await page.waitForTimeout(13_000);
  await page.screenshot({path: `${out}/live-after.png`});
} finally {
  edit('clear');
  await browser.close();
}
