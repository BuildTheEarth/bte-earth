// With all services and the fake server running: raises a tower while the map is open and times until it shows.
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
const require = createRequire(import.meta.url), {chromium} = require('playwright'), {BTE_PROJECTION} = require('bte-projection');
const root = fileURLToPath(new URL('../..', import.meta.url)), out = process.argv[2] ?? `${root}data`;
const lon = 4.3530, lat = 50.8480, p = BTE_PROJECTION.fromGeo({lat, lon});
const edit = action => execFileSync(`${root}tools/testworld/build/install/testworld/bin/testworld`, [action, `${root}data/testworld/world`, String(Math.floor(p.x)), String(Math.floor(p.y))], {stdio: 'ignore'});
const browser = await chromium.launch({args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']});
try {
  const page = await browser.newPage({viewport: {width: 560, height: 420}});
  await page.goto(`http://localhost:5173/#${lon},${lat - 0.0045},330,0,-28/`);
  await page.addStyleTag({content: '#panel, #status {display: none}'});
  await page.waitForFunction(() => window.bteEarth?.world.cells.size > 0, null, {timeout: 20_000});
  await page.waitForTimeout(14_000);
  await page.screenshot({path: `${out}/live-before.png`});
  /** Height of the highest block there, in metres. */
  const height = () => page.evaluate(([lon, lat]) => window.bteEarth.world.getHeight({longitude: lon * Math.PI / 180, latitude: lat * Math.PI / 180}), [lon, lat]);
  const before = await height();
  edit('tower');
  const start = Date.now();
  while (!(await height() > before + 20)) {
    if (Date.now() - start > 60_000) throw new Error('The tower did not appear');
    await page.waitForTimeout(250);
  }
  console.log(`the tower stood on the open map after ${((Date.now() - start) / 1000).toFixed(1)} s, ${(await height() - before).toFixed(0)} blocks high`);
  await page.waitForTimeout(3000);
  await page.screenshot({path: `${out}/live-after.png`});
} finally {
  edit('clear');
  await browser.close();
}
