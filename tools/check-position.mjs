// Takes the finished full-detail tiles back to block coordinates with an independent projection library
// and checks that every tile edge lands on the 128-block grid, inside the cell that lists the tile.
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import zlib from 'node:zlib';
import {createRequire} from 'node:module';
import {MeshoptDecoder} from 'meshoptimizer';
const {BTE_PROJECTION} = createRequire(import.meta.url)('bte-projection');

await MeshoptDecoder.ready;
const dir = process.argv[2] ?? fileURLToPath(new URL('../data/tiles/', import.meta.url));
const A = 6378137, E2 = 0.00669437999014;

function toBlock([x, y, z]) {
  const p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - E2)), n = 0;
  for (let i = 0; i < 8; i++) {
    n = A / Math.sqrt(1 - E2 * Math.sin(lat) ** 2);
    lat = Math.atan2(z + E2 * n * Math.sin(lat), p);
  }
  const block = BTE_PROJECTION.fromGeo({lat: lat * 180 / Math.PI, lon: Math.atan2(y, x) * 180 / Math.PI});
  return [block.x, p / Math.cos(lat) - n, block.y];
}

let tiles = 0, worst = 0, worstHeight = 0, inside = 0;
const world = JSON.parse(fs.readFileSync(`${dir}/manifest.json`));
for (const cell of world.groups.flatMap(g => JSON.parse(fs.readFileSync(`${dir}/${g.uri}`)).cells)) {
  const [cx, cz] = cell.id.split('_').map(Number);
  const visit = node => {
    if (node.children?.length) return node.children.forEach(visit);
    const glb = zlib.gunzipSync(fs.readFileSync(`${dir}/cells/${node.content.uri}`));
    const jsonLength = glb.readUInt32LE(12), gltf = JSON.parse(glb.subarray(20, 20 + jsonLength)), bin = glb.subarray(28 + jsonLength);
    const m = gltf.nodes[0].matrix, lo = [Infinity, Infinity, Infinity], hi = lo.map(v => -v);
    for (const p of gltf.meshes[0].primitives) {
      if (gltf.materials[p.material].alphaMode !== 'OPAQUE') continue; // plants may lean over the edge
      const accessor = gltf.accessors[p.attributes.POSITION], e = gltf.bufferViews[accessor.bufferView].extensions.EXT_meshopt_compression;
      const out = new Uint8Array(e.count * e.byteStride);
      MeshoptDecoder.decodeGltfBuffer(out, e.count, e.byteStride, bin.subarray(e.byteOffset, e.byteOffset + e.byteLength), e.mode);
      const view = new DataView(out.buffer);
      for (let i = 0; i < e.count; i++) {
        const v = [0, 2, 4].map(o => view.getUint16(i * e.byteStride + o, true));
        // only the tile's own edges are needed, so skip the expensive conversion elsewhere
        if (!v.some((c, k) => c === accessor.min[k] || c === accessor.max[k])) continue;
        const g = [0, 1, 2].map(r => m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r]);
        const b = toBlock([g[0], -g[2], g[1]]);
        for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], b[k]); hi[k] = Math.max(hi[k], b[k]); }
      }
    }
    const off = v => Math.abs(v - Math.round(v / 128) * 128);
    worst = Math.max(worst, off(lo[0]), off(lo[2]), off(hi[0]), off(hi[2]));
    worstHeight = Math.max(worstHeight, Math.abs(lo[1] * 16 - Math.round(lo[1] * 16)) / 16);
    if (Math.floor((lo[0] + hi[0]) / 2 / 4096) === cx && Math.floor((lo[2] + hi[2]) / 2 / 4096) === cz) inside++;
    tiles++;
  };
  visit(cell.root ?? JSON.parse(fs.readFileSync(`${dir}/${cell.uri}`)).root);
}
console.log(`${tiles} full-detail tiles, ${inside} in the right cell; worst edge error ${worst.toFixed(3)} blocks, height ${worstHeight.toFixed(4)} blocks`);
if (inside !== tiles || worst > 0.05) process.exit(1);
