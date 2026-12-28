import type {Layer} from './layers';

/**
 * Generated ground in the flat colours of a paper map, so that it is not taken for a build.
 * By land cover, as in ground.worker.ts.
 */
export const SHADES: Record<string, number> = {
  trees: 0xB4D8AE, shrubs: 0xD6E3BE, grass: 0xCFE8C2, crops: 0xEFEBCB, built: 0xE4E5E9, bare: 0xF1E5C9, snow: 0xFAFDFF, water: 0x86BEF3, wetland: 0xBDE0D3, mangroves: 0xA4D3B0, moss: 0xDCE6D2,
};

/** How the ground is drawn where no team has sent chunks: as a paper map, or as Minecraft would make it. */
export type Style = 'paper' | 'natural';
/** The paper map is solid up to the first height of the camera and gone from the second, in metres. In between one sees the natural colours through it. */
const PAPER_UNTIL = 2e6, SPACE_FROM = 6e6;

/** How much of the paper map there is, from 0 to 1. */
export function paperAt(height: number): number {
  const t = Math.max(0, Math.min(1, Math.log(height / PAPER_UNTIL) / Math.log(SPACE_FROM / PAPER_UNTIL)));
  return 1 - t * t * (3 - 2 * t);
}

/** Shows the ground that the map makes itself as Minecraft terrain, with grass, trees and fields, instead of as a paper map. */
export class GeneratedTerrain implements Layer {
  readonly definition = {id: 'terrain', name: 'Generated terrain', icon: 'ground', hint: 'Grass and trees where nobody has built yet', defaultOn: false} as const;

  constructor(private readonly show: (style: Style) => void, public enabled: boolean) {}

  get style(): Style {
    return this.enabled ? 'natural' : 'paper';
  }

  update() {
    this.show(this.style);
  }
}
