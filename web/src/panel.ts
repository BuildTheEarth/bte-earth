import {icon} from './icons';
import type {Layer} from './layers';

/** Short messages at the bottom of the map. */
export class Messages {
  private readonly box = document.querySelector<HTMLOutputElement>('#status')!;
  private timer = 0;
  private problem = '';

  /** Shows a message for a moment. */
  say(text: string) {
    clearTimeout(this.timer);
    this.box.textContent = text || this.problem;
    if (text) this.timer = window.setTimeout(() => this.box.textContent = this.problem, 3500);
  }

  /** Shows a message until it is replaced by an empty one. */
  setProblem(text: string) {
    if (text === this.problem) return;
    this.problem = text;
    this.say('');
  }
}

/** A sheet beside the view buttons, with the button that opens it. Only one is open at a time. */
export class Sheet {
  private static current?: Sheet;
  readonly button = document.createElement('button');

  constructor(private readonly sheet: HTMLElement, label: string, picture: Element, private readonly onOpen = () => {}) {
    const {button} = this;
    button.type = 'button';
    button.ariaLabel = button.title = label;
    button.setAttribute('aria-controls', sheet.id);
    button.append(picture);
    button.onclick = () => this.open(sheet.hidden);
    // choosing something on the map puts the sheet away
    addEventListener('pointerdown', event => {
      if (!sheet.hidden && !(event.target as Element).closest(`#${sheet.id}, #controls`)) this.open(false);
    });
    addEventListener('keydown', event => {
      if (event.key !== 'Escape' || sheet.hidden) return;
      event.stopImmediatePropagation(); // the place card stays open
      this.open(false);
      button.focus();
    }, {capture: true});
    this.open(false);
  }

  open(show: boolean) {
    if (show && Sheet.current !== this) Sheet.current?.open(false);
    if (show) Sheet.current = this;
    this.sheet.hidden = !show;
    this.button.ariaExpanded = String(show);
    if (show) this.onOpen();
  }
}

/** The button and sheet that switch layers on and off. */
export class LayerPanel {
  private readonly sheet = document.querySelector<HTMLElement>('#layers')!;
  private readonly rows = new Map<Layer, {row: HTMLButtonElement; note: HTMLElement; count?: number}>();

  constructor(layers: Layer[], private readonly height: () => number, onChange: () => void) {
    document.querySelector('#controls')!.prepend(new Sheet(this.sheet, 'Layers', icon('layers')).button);

    const rows = document.createElement('div');
    this.sheet.append(rows);
    for (const layer of layers) {
      const row = document.createElement('button'), text = document.createElement('span'), note = document.createElement('small'), knob = document.createElement('i');
      const {name, icon: picture} = layer.definition;
      row.type = 'button';
      row.role = 'switch';
      row.dataset.layer = layer.definition.id;
      text.append(name, note);
      row.append(icon(picture, picture === 'players' ? 4 : 3), text, knob);
      row.onclick = () => {
        layer.enabled = !layer.enabled;
        layer.update();
        this.refresh();
        onChange();
      };
      rows.append(row);
      this.rows.set(layer, {row, note});
    }
    this.refresh();
  }

  refresh() {
    for (const [layer, {row, note, count}] of this.rows) {
      const {maxHeight = Infinity, hint = ''} = layer.definition;
      row.ariaChecked = String(layer.enabled);
      note.textContent = layer.enabled && this.height() > maxHeight ? 'Zoom in to see them' : layer.enabled && count !== undefined ? `${count} online` : hint;
    }
  }

  setCount(layer: Layer, count: number | undefined) {
    this.rows.get(layer)!.count = count;
    this.refresh();
  }
}

/** Fills the lower edge of the search box while the map loads. */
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
