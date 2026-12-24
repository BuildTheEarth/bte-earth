import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {download, type FileCache} from './files.ts';
import {packGround} from './ground.ts';
import {LandCover} from './landcover.ts';

export const landName = (z: number, x: number, y: number) => `land/${z}/${x}_${y}.gz`;

/** Heights and land cover of map tiles. */
export class Land {
  private readonly files: FileCache;
  private readonly cover: LandCover;

  constructor(files: FileCache) {
    this.files = files;
    this.cover = new LandCover(files.folder);
  }

  /** @return name of the file in the cache */
  get(z: number, x: number, y: number): Promise<string> {
    return this.files.get(landName(z, x, y), 1e6, async () => {
      // earlier versions kept both parts apart
      const {folder} = this.files, heights = path.join(folder, `elevation/${z}_${x}_${y}.png`), classes = path.join(folder, `ground/${z}/${x}_${y}.gz`);
      const [a, b] = await Promise.all([
        fs.existsSync(heights) ? fsp.readFile(heights) : download(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`),
        fs.existsSync(classes) ? fsp.readFile(classes).then(data => gunzipSync(data)) : this.cover.tile(z, x, y),
      ]);
      return packGround(z, a, b);
    });
  }
}
