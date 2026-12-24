import {icon} from './icons';
import type {Layer} from './layers';

/** Layers as the items of a Minecraft hotbar: click them or press their number. */
export class Hotbar {
  private readonly status = document.querySelector<HTMLOutputElement>('#status')!;
  private readonly slots = new Map<Layer, {button: HTMLButtonElement; count: HTMLElement}>();
  private timer = 0;
  private problem = '';

  constructor(layers: Layer[], private readonly height: () => number, onChange: () => void) {
    layers.forEach((layer, i) => {
      const {name, icon: picture} = layer.definition, button = document.createElement('button'), count = document.createElement('span');
      button.type = 'button';
      button.title = `${name} (${i + 1})`;
      count.className = 'count';
      button.append(icon(picture, picture === 'players' ? 4 : 3), name, count);
      button.onclick = () => {
        layer.enabled = !layer.enabled;
        layer.update();
        this.refresh();
        this.say(!layer.enabled ? `${name} off` : this.tooFar(layer) ? `Zoom in to see ${name.toLowerCase()}` : layer.definition.hint ?? `${name} on`);
        onChange();
      };
      document.querySelector('#layers')!.append(button);
      this.slots.set(layer, {button, count});
    });
    addEventListener('keydown', event => {
      if (event.target instanceof HTMLInputElement || event.ctrlKey || event.metaKey || event.altKey) return;
      if (/^[1-9]$/.test(event.key)) [...this.slots.values()][Number(event.key) - 1]?.button.click();
    });
    this.refresh();
  }

  private tooFar(layer: Layer): boolean {
    return this.height() > (layer.definition.maxHeight ?? Infinity);
  }

  refresh() {
    for (const [layer, {button}] of this.slots) {
      button.ariaPressed = String(layer.enabled);
      button.dataset.tooFar = String(this.tooFar(layer));
    }
  }

  /** Like the number on a stack of items. */
  setCount(layer: Layer, count: number | undefined) {
    const {button, count: box} = this.slots.get(layer)!, {name} = layer.definition;
    box.textContent = count ? String(count) : '';
    if (count === undefined) button.removeAttribute('aria-label');
    else button.ariaLabel = `${name}, ${count} online`;
  }

  /** Shows a short message above the hotbar for a moment. */
  say(text: string) {
    clearTimeout(this.timer);
    this.status.textContent = text || this.problem;
    if (text) this.timer = window.setTimeout(() => this.status.textContent = this.problem, 3500);
  }

  /** Shows a message until it is replaced by an empty one. */
  setProblem(text: string) {
    if (text === this.problem) return;
    this.problem = text;
    this.say('');
  }
}

/** The experience bar: fills up while the map loads. */
export function setUpLoadingBar(waiting: () => number) {
  const bar = document.querySelector<HTMLElement>('#loading')!, fill = bar.querySelector('i')!;
  let most = 0, quiet = 0;
  setInterval(() => {
    const now = waiting();
    quiet = now ? 0 : quiet + 1;
    if (quiet > 2) most = 0; // a short pause is not the end
    most = Math.max(most, now);
    bar.hidden = most < 3;
    if (!most) return;
    const done = 1 - now / most;
    fill.style.transform = `scaleX(${Math.max(0.04, done)})`;
    bar.ariaValueNow = String(Math.round(done * 100));
  }, 250);
}
