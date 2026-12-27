import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export async function download(url: string, seconds = 30): Promise<Uint8Array> {
  const r = await fetch(url, {signal: AbortSignal.timeout(seconds * 1000)});
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

/** Never leaves a half-written file under its final name. */
function save(file: string, data: Uint8Array) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const temporary = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(temporary, data);
  fs.renameSync(temporary, file);
}

const DAY_MS = 864e5;
/** Folders that grow with every place somebody looks at. What is in them can always be made again. */
const GROWING = ['land', 'borders-1', 'roads-1', 'names-1', 'places-1', 'spots-1', 'skins', 'heads-1', 'found-1', 'areas-1', 'elevation', 'ground'];

/** Files that were downloaded or worked out before. */
export class FileCache {
  private readonly running = new Map<string, Promise<unknown>>();
  readonly folder: string;

  constructor(folder: string) {
    this.folder = folder;
  }

  has(name: string) {
    return fs.existsSync(path.join(this.folder, name));
  }

  /** Makes a file once, even if many visitors ask for it at the same time. An old copy is used until its refresh is done. */
  async get(name: string, maxAgeHours: number, make: () => Promise<Uint8Array>): Promise<string> {
    const file = path.join(this.folder, name), now = Date.now(), info = fs.statSync(file, {throwIfNoEntry: false});
    if (info && now - info.mtimeMs < maxAgeHours * 3.6e6) {
      // remembers when it was last used, for trim(). The half second keeps the time in the ETag the same
      if (now - info.atimeMs > DAY_MS && GROWING.includes(name.split('/')[0])) fs.utimes(file, now / 1000, Math.floor(info.mtimeMs / 1000) + 0.5, () => {});
      return name;
    }
    let job = this.running.get(name);
    if (!job) {
      job = make().then(data => save(file, data)).finally(() => this.running.delete(name));
      this.running.set(name, job);
    }
    if (info) job.catch(error => console.error(`Keeping the old ${name}:`, error));
    else await job;
    return name;
  }

  /**
   * Deletes what was not used for the longest time, once the growing folders together are too large.
   * @return bytes before and after
   */
  async trim(limit: number): Promise<[number, number]> {
    const files: {file: string; size: number; used: number}[] = [];
    for (const name of GROWING) {
      const folder = path.join(this.folder, name);
      if (!fs.existsSync(folder)) continue;
      for await (const entry of await fsp.opendir(folder, {recursive: true})) {
        if (!entry.isFile()) continue;
        const file = path.join(entry.parentPath, entry.name), info = await fsp.stat(file).catch(() => undefined);
        if (info) files.push({file, size: info.size, used: Math.max(info.atimeMs, info.mtimeMs)});
      }
    }
    const before = files.reduce((sum, f) => sum + f.size, 0);
    let now = before;
    if (before > limit) {
      files.sort((a, b) => a.used - b.used);
      for (const f of files) {
        if (now <= limit * 0.9) break;
        await fsp.rm(f.file, {force: true});
        now -= f.size;
      }
    }
    return [before, now];
  }

  /** Trims once a day, also when several processes share the folder. */
  keepBelow(limit: number) {
    const mark = path.join(this.folder, 'trimmed'), check = async () => {
      try {
        const last = fs.statSync(mark, {throwIfNoEntry: false});
        if (last && Date.now() - last.mtimeMs < DAY_MS) return;
        fs.mkdirSync(this.folder, {recursive: true});
        fs.writeFileSync(mark, '');
        const [before, after] = await this.trim(limit);
        fs.writeFileSync(mark, String(after)); // for metrics.ts
        if (after < before) console.log(`The cache was ${(before / 1e9).toFixed(1)} GB; the least used part was deleted, ${(after / 1e9).toFixed(1)} GB are left`);
      } catch (error) {
        console.error('The cache could not be checked:', error);
      }
    };
    setTimeout(check, Math.random() * 60_000 + 30_000).unref();
    setInterval(check, 3.6e6 * (1 + Math.random())).unref();
  }
}
