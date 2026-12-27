import type {Layer} from './layers';

/** The word in links for this layer being off. Older links do not mention it, and must keep showing the generated ground. */
export const PLAIN = 'plain';

/**
 * Generated ground looks like a map in Minecraft that nobody has explored yet: shades of old paper.
 * By land cover, as in ground.worker.ts.
 */
export const SHADES: Record<string, number> = {
  trees: 0xB99C6B, shrubs: 0xD0B585, grass: 0xDCC498, crops: 0xE3CD9F, built: 0xD3BE98, bare: 0xEAD7AE, snow: 0xF3E8CE, water: 0xA8B3A6, wetland: 0xC0B78F, mangroves: 0xAE9A6C, moss: 0xD8C7A0,
};

/** The blocks that the map makes itself where no team has sent chunks. Without them, only the shape of the land is left. */
export class GeneratedGround implements Layer {
  readonly definition = {id: 'generated', name: 'Generated ground', icon: 'ground', hint: 'Turn off to tell real chunks apart', defaultOn: true} as const;

  constructor(private readonly show: (plain: boolean) => void, public enabled: boolean) {}

  update() {
    this.show(!this.enabled);
  }
}
