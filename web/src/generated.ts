import type {Layer} from './layers';

/** The word in links for this layer being off. Older links do not mention it, and must keep showing the generated ground. */
export const PLAIN = 'plain';

/** The blocks that the map makes itself where no team has sent chunks. Without them, only the shape of the land is left. */
export class GeneratedGround implements Layer {
  readonly definition = {id: 'generated', name: 'Generated ground', icon: 'ground', hint: 'Turn off to tell real chunks apart', defaultOn: true} as const;

  constructor(private readonly show: (plain: boolean) => void, public enabled: boolean) {}

  update() {
    this.show(!this.enabled);
  }
}
