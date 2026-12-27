import type {Layer} from './layers';

/** The word in links for this layer being off. Older links do not mention it, and must keep showing the generated ground. */
export const PLAIN = 'plain';

/** Generated ground is paler than real chunks: how much of its colour is left, and how much of this light grey is mixed in. */
export const FADED = {colour: 0.85, light: 0.45, grey: [232, 236, 226]};

/** The blocks that the map makes itself where no team has sent chunks. Without them, only the shape of the land is left. */
export class GeneratedGround implements Layer {
  readonly definition = {id: 'generated', name: 'Generated ground', icon: 'ground', hint: 'Turn off to tell real chunks apart', defaultOn: true} as const;

  constructor(private readonly show: (plain: boolean) => void, public enabled: boolean) {}

  update() {
    this.show(!this.enabled);
  }
}
