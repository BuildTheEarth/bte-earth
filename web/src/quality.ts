import type {Viewer} from 'cesium';
import type {MinecraftWorld} from './world';

/** Phones have less memory and slower graphics than computers. */
export const PHONE = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;

/** Lowers the detail of the world while the map is not smooth, and brings it back when there is room. */
export class Quality {
  /** Smallest allowed error in pixels; higher is coarser. */
  private readonly best = PHONE ? 12 : 6;
  private readonly worst = PHONE ? 32 : 20;
  private frames = 0;
  adapt = true;

  constructor(viewer: Viewer, private readonly world: MinecraftWorld) {
    world.setDetail(this.best);
    viewer.scene.postRender.addEventListener(() => this.frames++);
    let since = performance.now();
    document.addEventListener('visibilitychange', () => since = NaN);
    setInterval(() => {
      const now = performance.now(), fps = this.frames / (now - since) * 1000; // NaN after the page was in the background
      since = now;
      this.frames = 0;
      if (!this.adapt || document.hidden) return;
      if (fps < 24) world.setDetail(Math.min(this.worst, this.world.detail * 1.3));
      else if (fps > 45) world.setDetail(Math.max(this.best, this.world.detail / 1.1));
    }, 3000);
  }
}
