import type {Viewer} from 'cesium';
import type {MinecraftWorld} from './world';

/** Phones have less memory and slower graphics than computers. */
export const PHONE = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;

/** Lowers the detail of the world while the map is not smooth, and brings it back when there is room. */
export class Quality {
  /** Largest size of a block in pixels before it is split; higher is coarser. */
  private readonly best = PHONE ? 7 : 4;
  private readonly worst = PHONE ? 18 : 12;
  private frames = 0;
  adapt = true;
  /** Pixels per point of the page: sharper than two cannot be seen. */
  private readonly sharp = Math.min(devicePixelRatio, 2) / devicePixelRatio;
  private readonly blurry = Math.min(devicePixelRatio, 1) / devicePixelRatio;

  constructor(private readonly viewer: Viewer, private readonly world: MinecraftWorld) {
    world.setDetail(this.best);
    viewer.resolutionScale = this.sharp;
    viewer.scene.postRender.addEventListener(() => this.frames++);
    let since = performance.now();
    document.addEventListener('visibilitychange', () => since = NaN);
    setInterval(() => {
      const now = performance.now(), fps = this.frames / (now - since) * 1000; // NaN after the page was in the background
      since = now;
      this.frames = 0;
      if (!this.adapt || document.hidden) return;
      // fewer pixels first: that helps most and shows least
      const scale = this.viewer.resolutionScale;
      if (fps < 24) {
        if (scale > this.blurry) this.viewer.resolutionScale = Math.max(this.blurry, scale * 0.75);
        else world.setDetail(Math.min(this.worst, this.world.detail * 1.3));
      } else if (fps > 45) {
        if (this.world.detail > this.best) world.setDetail(Math.max(this.best, this.world.detail / 1.1));
        else if (scale < this.sharp && fps > 55) this.viewer.resolutionScale = Math.min(this.sharp, scale * 1.1);
      }
    }, 3000);
  }
}
