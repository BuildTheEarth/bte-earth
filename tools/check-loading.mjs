// How long the map takes to get sharp on a connection like a visitor's: after opening it, after moving 700 m, and in a valley without builds.
// Usage: node check-loading.mjs URL [MEGABITS] [LATENCY_MS] [FOLDER_FOR_PICTURES]
import http from 'node:http';
import {createRequire} from 'node:module';
const {chromium} = createRequire(import.meta.url)('playwright');
const [url = 'http://127.0.0.1:8080', megabits = '50', latency = '40', pictures] = process.argv.slice(2);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// The browser can only slow down the page itself and not its background threads, so everything goes through a slow line here.
let requests = 0, bytes = 0, last = 0, free = 0;
const line = http.createServer(async (req, res) => {
  await wait(+latency);
  http.get(url + req.url, {headers: {...req.headers, host: new URL(url).host}}, async answer => {
    res.writeHead(answer.statusCode, answer.headers);
    for await (const chunk of answer) {
      // all answers share the line
      free = Math.max(free, performance.now()) + chunk.length / (megabits * 125);
      if (free - performance.now() > 1) await wait(free - performance.now());
      res.write(chunk);
      bytes += chunk.length;
    }
    res.end();
    requests++;
    last = Date.now();
  }).on('error', () => res.destroy());
});
await new Promise(resolve => line.listen(0, '127.0.0.1', resolve));
const slow = `http://127.0.0.1:${line.address().port}`;

const browser = await chromium.launch({args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']});
const page = await browser.newPage({viewport: {width: 1440, height: 900}});
// Without a graphics card, drawing would take all the time. A folder for pictures turns it on.
if (!pictures) await page.addInitScript(() => {
  for (const f of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) WebGL2RenderingContext.prototype[f] = () => {};
});
/** Goes somewhere and waits until everything that the view needs is there. */
async function settle(title, name, action) {
  requests = bytes = last = 0;
  const start = Date.now();
  await action();
  let first = 0, sharp = 0;
  while (Date.now() - start < 28_000 && !(sharp && Date.now() - sharp > 1000)) {
    const state = await page.evaluate(() => {
      const w = window.bteEarth?.world;
      return w && {some: w.stats ? w.stats().tiles > 0 : true, done: !w.waiting() && (w.stats ? w.stats().tiles > 0 : window.bteEarth.viewer.scene.globe.tilesLoaded)};
    }).catch(() => undefined);
    if (state?.some) first ||= Date.now();
    if (!state?.done) sharp = 0;
    else sharp ||= Date.now();
    await wait(50);
  }
  const after = t => t ? `${((t - start) / 1000).toFixed(1)} s` : 'not within 28 s';
  console.log(`${title}: something to see after ${after(first)}, sharp after ${after(sharp)}, last file after ${after(last)}, ${requests} files, ${(bytes / 1e6).toFixed(1)} MB`);
  if (pictures) await page.screenshot({path: `${pictures}/${name}.png`});
}
const go = (...view) => page.evaluate(v => window.bteEarth.goTo(v, 0), view);
try {
  await settle('open', 'open', () => page.goto(`${slow}/#4.3530,50.8435,150,0,-25/`, {waitUntil: 'commit'}));
  await settle('700 m further', 'move', () => go(4.3500, 50.8490, 150, 200, -25));
  await settle('valley without builds', 'valley', () => go(7.6377, 45.0010, 300, 0, -40));
} finally {
  await browser.close();
  line.close();
  line.closeAllConnections();
}
