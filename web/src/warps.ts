import type {Layer} from './layers';
import type {MapNames} from './names';

/** A named place on a server that players can teleport to. */
export interface Warp {
  name: string;
  /** Where the server has it from, such as "essentials". */
  source: string;
  /** What players type to get there. */
  command: string;
  lon: number;
  lat: number;
  height: number;
}

const POLL_MS = 300_000, RETRY_MS = 30_000;
/** The word in links for this layer being off. Links from before there were warps do not mention it. */
export const NO_WARPS = 'no-warps';

/** The warps of all servers. MapNames draws them, so that they and the names of places make room for each other. */
export class WarpsLayer implements Layer {
  readonly definition = {id: 'warps', name: 'Warps', icon: 'warps', hint: 'Places to teleport to in the game', defaultOn: true} as const;
  /** Everything there is, also while the layer is off. */
  all: Warp[] = [];

  constructor(private readonly names: MapNames, public enabled: boolean, private readonly onList: () => void) {
    void this.load();
  }

  update() {
    this.names.showWarps(this.enabled ? this.all : []);
  }

  private async load() {
    let wait = POLL_MS;
    try {
      if (!document.hidden || !this.all.length) {
        const response = await fetch('/api/warps', {signal: AbortSignal.timeout(20_000)});
        if (!response.ok) throw new Error(`Warps: ${response.status}`);
        const {warps}: {warps: Warp[]} = await response.json();
        this.all = warps.map(w => ({...w, name: w.name.replace(/_+/g, ' ').trim() || w.name})); // the command keeps the exact name
        this.update();
        this.onList();
      }
    } catch (error) {
      console.error(error);
      wait = RETRY_MS;
    }
    setTimeout(() => this.load(), wait);
  }

  /** The warp at a place from a link, which has six decimals. */
  at(lon: number, lat: number): Warp | undefined {
    return this.all.find(w => Math.abs(w.lon - lon) < 1e-6 && Math.abs(w.lat - lat) < 1e-6);
  }

  /** Those whose name starts with a text, or has it somewhere. */
  find(text: string): {kind: 'warp'; name: string; detail: string; lon: number; lat: number; size: number}[] {
    const wanted = text.toLowerCase().replace(/^\/?warp\s+/, '').replace(/_+/g, ' ').trim();
    if (wanted.length < 2) return [];
    return this.all.map(w => ({w, at: w.name.toLowerCase().indexOf(wanted)})).filter(f => f.at >= 0)
      .sort((a, b) => Math.min(a.at, 1) - Math.min(b.at, 1) || a.w.name.localeCompare(b.w.name)).map(({w}) => ({kind: 'warp', name: w.name, detail: w.command, lon: w.lon, lat: w.lat, size: 150}));
  }
}
