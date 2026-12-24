// Decodes every tile with the official meshopt decoder and checks that all vertices and indices are valid.
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import zlib from 'node:zlib';
import {MeshoptDecoder} from 'meshoptimizer';

await MeshoptDecoder.ready;
const dir = process.argv[2] ?? fileURLToPath(new URL('../data/tiles/', import.meta.url));
let tiles = 0, triangles = 0;
for (const name of fs.readdirSync(`${dir}/tiles`, {recursive: true}).filter(f => f.endsWith('.glb'))) {
  const glb = zlib.gunzipSync(fs.readFileSync(`${dir}/tiles/${name}`));
  const jsonLength = glb.readUInt32LE(12);
  const gltf = JSON.parse(glb.subarray(20, 20 + jsonLength));
  const bin = glb.subarray(28 + jsonLength);
  if (glb.length !== glb.readUInt32LE(8)) throw new Error(`${name}: wrong length`);
  const views = gltf.bufferViews.map(v => {
    const e = v.extensions.EXT_meshopt_compression, out = new Uint8Array(e.count * e.byteStride);
    MeshoptDecoder.decodeGltfBuffer(out, e.count, e.byteStride, bin.subarray(e.byteOffset, e.byteOffset + e.byteLength), e.mode);
    return new DataView(out.buffer);
  });
  for (const p of gltf.meshes[0].primitives) {
    const pos = gltf.accessors[p.attributes.POSITION], idx = gltf.accessors[p.indices];
    const lo = [65535, 65535, 65535], hi = [0, 0, 0];
    for (let i = 0; i < pos.count; i++) for (let k = 0; k < 3; k++) {
      const v = views[pos.bufferView].getUint16(i * 20 + k * 2, true);
      lo[k] = Math.min(lo[k], v); hi[k] = Math.max(hi[k], v);
    }
    if (`${lo}|${hi}` !== `${pos.min}|${pos.max}`) throw new Error(`${name}: positions decode to ${lo}|${hi}, expected ${pos.min}|${pos.max}`);
    for (let i = 0; i < idx.count; i++) {
      const expected = Math.floor(i / 6) * 4 + [0, 1, 2, 0, 2, 3][i % 6];
      if (views[idx.bufferView].getUint32(i * 4, true) !== expected) throw new Error(`${name}: bad index ${i}`);
    }
    triangles += idx.count / 3;
  }
  tiles++;
}
console.log(`${tiles} tiles valid, ${triangles} triangles`);
