// Makes the list of towns that visitors can search. Run once, or again for newer data: node src/build-places.ts [CACHE_FOLDER]
import fs from 'node:fs';
import path from 'node:path';
import {gzipSync, inflateRawSync} from 'node:zlib';
import {searchText} from './search.ts';

const SOURCE = 'https://download.geonames.org/export/dump/';
const out = path.join(path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '../../data/cache')), 'places.gz');

async function download(name: string): Promise<Buffer> {
  const r = await fetch(SOURCE + name);
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

/** Unpacks the first file of a zip archive. */
function unzip(zip: Buffer): Buffer {
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1')), entry = zip.readUInt32LE(end + 16);
  if (zip.readUInt16LE(entry + 10) !== 8) throw new Error('Unexpected zip compression');
  const size = zip.readUInt32LE(entry + 20), local = zip.readUInt32LE(entry + 42);
  const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
  return inflateRawSync(zip.subarray(start, start + size));
}

const [zip, regionFile] = await Promise.all([download('cities1000.zip'), download('admin1CodesASCII.txt')]);
const regions = new Map(regionFile.toString().split('\n').map(l => l.split('\t')).map(f => [f[0], f[1]]));
const countries = new Intl.DisplayNames('en', {type: 'region'});
const rows = unzip(zip).toString().split('\n').filter(Boolean).map(l => l.split('\t'));
const lines = rows.filter(f => f[7] !== 'PPLX') // parts of a town, which often repeat its name
  .sort((a, b) => Number(b[14]) - Number(a[14]))
  .map(f => {
    // codes of airports and stations are left out: "MUN" is not Munich
    const [, name, ascii, others, lat, lon] = f, region = regions.get(`${f[8]}.${f[10]}`) ?? '';
    let country = f[8];
    try {
      country = countries.of(f[8]) ?? f[8];
    } catch {
      // not a region code
    }
    const detail = [region === name ? '' : region, country].filter(Boolean).join(', ');
    return [name, detail, lon, lat, f[14], searchText([name, ascii], others.split(',').filter(n => !/^[A-Z]{3,4}$/.test(n)), `${detail} ${f[8]}`)].join('\t');
  });
fs.mkdirSync(path.dirname(out), {recursive: true});
fs.writeFileSync(`${out}.tmp`, gzipSync(lines.join('\n')));
fs.renameSync(`${out}.tmp`, out);
console.log(`${out}: ${lines.length} towns, ${(fs.statSync(out).size / 1e6).toFixed(1)} MB`);
