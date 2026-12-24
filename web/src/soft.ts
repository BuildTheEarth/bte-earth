import * as Cesium from 'cesium';
import type {ImageryLayer, Scene} from 'cesium';
import {seconds} from './controls';

const {TileImagery} = Cesium as any;
const FADE_MS = 350;

/** What is known about one picture on the globe. */
interface Shown {
  /** When it appeared, or -Infinity if it is not to fade. */
  start: number;
  /** The last frames in which it, or something sharper in its place, was drawn. */
  drawn: number;
  finer: number;
}

/**
 * Cesium swaps the pictures on the globe for sharper ones at once, which shows as squares that jump.
 * This lets each new picture fade in over the coarser one that was there before.
 */
export class SoftGlobe {
  private readonly shown = new WeakMap<object, Shown>();
  private readonly layers = new WeakSet<object>();
  /** The picture whose layer was asked for last: Cesium asks for the strength of a layer right after that. */
  private current?: object;
  private now = 0;

  constructor(scene: Scene) {
    const provider = (scene.globe as any)._surface.tileProvider, show = provider.showTileThisFrame;
    if (!seconds(1) || typeof show !== 'function' || !TileImagery) return;
    provider.showTileThisFrame = (tile: any, frameState: any) => {
      this.prepare(tile, frameState.frameNumber);
      return show.call(provider, tile, frameState);
    };
    scene.preRender.addEventListener(() => this.now = performance.now());
  }

  /** Pictures of this layer fade in. */
  add(layer: ImageryLayer) {
    this.layers.add(layer);
    Object.defineProperty(layer, 'alpha', {get: () => {
      const start = this.current && this.shown.get(this.current)?.start;
      return start === undefined ? 1 : this.strength(start);
    }, set() {}});
  }

  private strength(start: number): number {
    const t = Math.min(1, (this.now - start) / FADE_MS);
    return Math.max(0.01, t * t * (3 - 2 * t)); // Cesium leaves out what cannot be seen at all, and has to count the same number twice
  }

  /** Puts the coarser pictures below those that are still fading. */
  private prepare(tile: any, frame: number) {
    const list = tile.data.imagery as any[];
    for (let i = list.length; i--;) if (list[i].isBelow) list.splice(i, 1)[0].freeResources();
    for (let i = 0; i < list.length; i++) {
      const entry = list[i], picture = entry.readyImagery;
      if (!picture || !this.watch(picture)) continue;
      const info = this.shown.get(picture)!;
      if (frame - info.drawn > 2) info.start = frame - info.finer <= 2 ? -Infinity : this.now;
      info.drawn = frame;
      const texture = entry.useWebMercatorT ? 'textureWebMercator' : 'texture';
      let below = picture, strength = this.strength(info.start);
      const lowest = i;
      for (let p = picture.parent, n = 0; p && n < 3; p = p.parent, n++) if (this.watch(p)) this.shown.get(p)!.finer = frame;
      while (strength < 1) {
        do below = below.parent; while (below && !below[texture]);
        if (!below || !this.watch(below)) break;
        const under = new TileImagery(undefined, entry.textureCoordinateRectangle, entry.useWebMercatorT);
        below.addReference();
        under.readyImagery = below;
        under.isBelow = true;
        list.splice(lowest, 0, under);
        i++; // where the entry is now
        const its = this.shown.get(below)!;
        if (its.start === Infinity) its.start = -Infinity;
        strength = this.strength(its.start);
      }
    }
  }

  /** @return whether it belongs to a layer that fades */
  private watch(picture: any): boolean {
    if (this.shown.has(picture)) return true;
    const layer = picture.imageryLayer;
    if (!this.layers.has(layer)) return false;
    this.shown.set(picture, {start: Infinity, drawn: -Infinity, finer: -Infinity});
    Object.defineProperty(picture, 'imageryLayer', {configurable: true, get: () => {
      this.current = picture;
      return layer;
    }});
    return true;
  }
}
