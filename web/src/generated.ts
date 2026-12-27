import type {Layer} from './layers';

/** The word in links for this layer being off. Older links do not mention it, and must keep showing the generated ground. */
export const PLAIN = 'plain';

/**
 * Generated ground in the flat colours of a paper map, so that it is not taken for a build.
 * By land cover, as in ground.worker.ts.
 */
export const SHADES: Record<string, number> = {
  trees: 0xB4D8AE, shrubs: 0xD6E3BE, grass: 0xCFE8C2, crops: 0xEFEBCB, built: 0xE4E5E9, bare: 0xF1E5C9, snow: 0xFAFDFF, water: 0x86BEF3, wetland: 0xBDE0D3, mangroves: 0xA4D3B0, moss: 0xDCE6D2,
};

/** How the pictures of the planet are drawn: as a paper map, in natural colours for the view from space, or as nothing but the shape of the land. */
export type Style = 'paper' | 'space' | 'plain';
/** The paper map is solid up to the first height of the camera and gone from the second, in metres. In between one sees the natural colours through it. */
const PAPER_UNTIL = 2e6, SPACE_FROM = 6e6;

/** How much of the paper map there is, from 0 to 1. */
export function paperAt(height: number): number {
  const t = Math.max(0, Math.min(1, Math.log(height / PAPER_UNTIL) / Math.log(SPACE_FROM / PAPER_UNTIL)));
  return 1 - t * t * (3 - 2 * t);
}

/** The blocks that the map makes itself where no team has sent chunks. Without them, only the shape of the land is left. */
export class GeneratedGround implements Layer {
  readonly definition = {id: 'generated', name: 'Generated ground', icon: 'ground', hint: 'Turn off to tell real chunks apart', defaultOn: true} as const;

  constructor(private readonly show: (plain: boolean) => void, public enabled: boolean) {}

  update() {
    this.show(!this.enabled);
  }
}
