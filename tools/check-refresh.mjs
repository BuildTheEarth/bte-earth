// Opens the globe, publishes a changed cell and checks that the page swaps only that cell.
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import {createRequire} from 'node:module';
const {chromium} = createRequire(import.meta.url)('playwright');
const dir = fileURLToPath(new URL('../data/tiles/', import.meta.url)), file = `${dir}manifest.json`;
const original = fs.readFileSync(file, 'utf8');
const manifest = JSON.parse(original);
let group, list, cell; // the one in view
for (const g of manifest.groups) for (const c of (list = JSON.parse(fs.readFileSync(dir + g.uri, 'utf8'))).cells) if (!cell && Math.hypot(c.center[0] - 4.3525, c.center[1] - 50.8) < 0.1) [group, cell, g.list] = [g, c, list];
const copy = cell.uri.replace(/\.json$/, '-changed.json'), groupCopy = group.uri.replace(/\.json$/, '-changed.json');
const browser = await chromium.launch({args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']});
try {
  const page = await browser.newPage({viewport: {width: 320, height: 240}});
  await page.goto('http://localhost:5173/#4.3525,50.80,9000,0,-60/');
  await page.waitForFunction(() => window.bteEarth, null, {timeout: 20_000});
  const state = () => page.evaluate(() => ({uris: [...window.bteEarth.world.cells.values()].filter(c => c.kind === 'build').map(c => c.uri), primitives: window.bteEarth.viewer.scene.primitives.length}));
  const before = await state();
  fs.copyFileSync(dir + cell.uri, dir + copy);
  cell.uri = copy;
  fs.writeFileSync(dir + groupCopy, JSON.stringify(group.list));
  group.uri = groupCopy;
  delete group.list;
  fs.writeFileSync(file, JSON.stringify(manifest));
  await page.waitForFunction(uri => [...window.bteEarth.world.cells.values()].filter(c => c.kind === 'build').some(c => c.uri === uri), copy, {timeout: 25_000});
  await page.waitForTimeout(11_000);
  const after = await state();
  const changed = after.uris.filter(u => !before.uris.includes(u)).length;
  console.log(`${changed} of ${after.uris.length} cells swapped, map objects ${before.primitives} -> ${after.primitives}`);
  if (changed !== 1 || before.primitives !== after.primitives) process.exitCode = 1;
} finally {
  fs.writeFileSync(file, original);
  fs.rmSync(dir + copy, {force: true});
  fs.rmSync(dir + groupCopy, {force: true});
  await browser.close();
}
