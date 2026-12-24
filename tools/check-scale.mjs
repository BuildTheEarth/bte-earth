// Opens the map in a browser and reports what it downloads and how much memory it needs, for a world of any size.
// node check-scale.mjs URL [SECONDS]
import {createRequire} from 'node:module';
const {chromium} = createRequire(import.meta.url)('playwright');
const [base, seconds = '30'] = process.argv.slice(2);
const browser = await chromium.launch({args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']});
for (const [name, view] of [['planet', '4,48,16000000,0,-90/'], ['city', '4.3525,50.8435,330,0,-32/']]) {
  const page = await browser.newPage({viewport: {width: 1000, height: 640}}), counts = {}, start = Date.now();
  let requests = 0, bytes = 0, builds = 0;
  page.on('response', r => {
    const kind = /\/tiles\/(\w+)/.exec(r.url())?.[1] ?? /127[^/]*\/(\w*)/.exec(r.url())?.[1] ?? 'other';
    counts[kind] = (counts[kind] ?? 0) + 1;
    if (kind === 'tiles') builds ||= Date.now() - start;
    requests++;
  });
  const client = await page.context().newCDPSession(page);
  await client.send('Network.enable');
  client.on('Network.loadingFinished', e => bytes += e.encodedDataLength);
  await page.goto(`${base}/#${view}`, {timeout: 60_000}).catch(e => console.log(String(e).split('\n')[0]));
  await page.waitForTimeout(seconds * 1000);
  const {usedSize} = await client.send('Runtime.getHeapUsage');
  console.log(`${name}: ${requests} requests, ${(bytes / 1e6).toFixed(1)} MB downloaded, ${(usedSize / 1e6).toFixed(0)} MB of memory in the page${builds ? `, first build after ${(builds / 1000).toFixed(1)} s` : ''}`, JSON.stringify(counts));
  await page.close();
}
await browser.close();
