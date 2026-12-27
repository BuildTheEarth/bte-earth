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

/** The blocks that the map makes itself where no team has sent chunks. Without them, only the shape of the land is left. */
export class GeneratedGround implements Layer {
  readonly definition = {id: 'generated', name: 'Generated ground', icon: 'ground', hint: 'Turn off to tell real chunks apart', defaultOn: true} as const;

  constructor(private readonly show: (plain: boolean) => void, public enabled: boolean) {}

  update() {
    this.show(!this.enabled);
  }
}
