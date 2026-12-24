import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {FileCache} from '../src/files.ts';
import {boxOfSquare, squaresOf} from '../src/squares.ts';

const DAY = 86400;

test('the cache keeps what was used last and never touches other files', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-')), cache = new FileCache(folder), old = Date.now() / 1000 - 100 * DAY;
  try {
    for (let i = 0; i < 10; i++) {
      await cache.get(`land/5/${i}_0.gz`, 1e6, async () => new Uint8Array(1000));
      fs.utimesSync(path.join(folder, `land/5/${i}_0.gz`), old + i, old + i);
    }
    fs.writeFileSync(path.join(folder, 'places.gz'), new Uint8Array(5000));
    fs.utimesSync(path.join(folder, 'places.gz'), old, old);
    // using the oldest one again saves it, and does not change how old its content is
    const second = () => Math.floor(fs.statSync(path.join(folder, 'land/5/0_0.gz')).mtimeMs / 1000), before = second();
    await cache.get('land/5/0_0.gz', 1e6, () => assert.fail('it is there already'));
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(second(), before);
    assert.deepEqual(await cache.trim(10_000), [10_000, 10_000]);
    assert.deepEqual(await cache.trim(5000), [10_000, 4000]);
    assert.deepEqual(fs.readdirSync(path.join(folder, 'land/5')).sort(), ['0_0.gz', '7_0.gz', '8_0.gz', '9_0.gz']);
    assert.ok(cache.has('places.gz'));
  } finally {
    fs.rmSync(folder, {recursive: true});
  }
});

test('squares of a box', () => {
  assert.deepEqual(squaresOf([4.3, 50.8, 4.4, 51], 10), [[524, 342], [524, 343]]);
  const [w, s, e, n] = boxOfSquare(10, 524, 343);
  assert.deepEqual(squaresOf([w + 1e-6, s + 1e-6, e - 1e-6, n - 1e-6], 10), [[524, 343]]);
  assert.equal(squaresOf([-181, -90, 181, 90], 1).length, 4);
});
