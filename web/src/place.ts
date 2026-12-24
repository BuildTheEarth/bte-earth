import {Cartesian3, Color, PointPrimitiveCollection, type PointPrimitive, type Scene} from 'cesium';
import {behindPlanet} from './horizon';

export interface Place {lon: number; lat: number; height?: number; name?: string; detail?: string}
interface Answer {team: {name: string; address: string; version: string} | null; claim: {name: string; finished: boolean} | null}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.textContent = text;
  if (className) e.className = className;
  return e;
}

/** Copies the text, or selects it where the browser does not allow copying. */
async function copy(text: string, button: HTMLButtonElement, shown?: HTMLElement) {
  const label = button.dataset.label ??= button.textContent!;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    if (shown) getSelection()?.selectAllChildren(shown);
    button.textContent = shown ? 'Press Ctrl+C' : 'Copy the address bar';
  }
  setTimeout(() => button.textContent = label, 2000);
}

function copyRow(title: string, text: string): HTMLElement[] {
  const row = element('div', '', 'copy'), code = element('code', text), button = element('button', 'Copy');
  button.ariaLabel = `Copy ${title.toLowerCase()}`;
  button.onclick = () => copy(text, button, code);
  row.append(code, button);
  return [element('h3', title), row];
}

/** Marks one place and tells how to get there in the game. */
export class PlaceCard {
  place?: Place;
  private readonly card = document.querySelector<HTMLElement>('#place')!;
  private readonly marker: PointPrimitive;

  /** @param onChange called when a place is selected or closed */
  constructor(scene: Scene, private readonly onChange: () => void) {
    this.marker = scene.primitives.add(new PointPrimitiveCollection()).add({
      show: false, pixelSize: 13, color: Color.fromCssColorString('#ff5a4f'), outlineColor: Color.WHITE, outlineWidth: 3, disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
    scene.preRender.addEventListener(() => {
      if (!this.place) return;
      if (this.place.height === undefined) {
        // a searched or shared place: put the marker on the ground as soon as that is loaded
        const p = this.place, ground = scene.globe.getHeight(scene.globe.ellipsoid.cartesianToCartographic(Cartesian3.fromDegrees(p.lon, p.lat)));
        this.marker.position = Cartesian3.fromDegrees(p.lon, p.lat, ground ?? 0);
      }
      this.marker.show = !behindPlanet(scene.camera.positionWC, this.marker.position);
    });
    addEventListener('keydown', event => {
      if (event.key === 'Escape' && !(event.target instanceof HTMLInputElement)) this.close();
    });
  }

  close() {
    if (!this.place) return;
    this.place = undefined;
    this.marker.show = false;
    this.card.hidden = true;
    this.onChange();
  }

  async show(place: Place) {
    this.place = place;
    this.marker.position = Cartesian3.fromDegrees(place.lon, place.lat, place.height ?? 0);
    this.onChange();
    const lat = place.lat.toFixed(6), lon = place.lon.toFixed(6);
    const close = element('button', '✕', 'close'), title = element('h2', place.name ?? 'Selected place'), team = element('div');
    close.ariaLabel = 'Close';
    close.onclick = () => this.close();
    const share = element('button', 'Copy link to this view', 'share');
    share.onclick = () => {
      this.onChange(); // the camera may still be moving
      copy(location.href, share);
    };
    team.ariaLive = 'polite';
    team.append(element('p', 'Looking up the build team…'));
    this.card.replaceChildren(close, title, ...place.detail ? [element('p', place.detail)] : [], element('p', `${lat}, ${lon}`), team, ...copyRow('Teleport command', `/tpll ${lat} ${lon}`), share);
    this.card.hidden = false;
    this.card.scrollTop = 0;
    let parts: HTMLElement[];
    try {
      const response = await fetch(`/api/place?lon=${lon}&lat=${lat}`, {signal: AbortSignal.timeout(30_000)});
      if (!response.ok) throw new Error(`Place: ${response.status}`);
      const {team: t, claim}: Answer = await response.json();
      if (this.place !== place) return;
      if (claim?.name && !place.name) title.textContent = claim.name;
      parts = claim ? [element('p', claim.finished ? 'Finished claim' : 'Claim in progress')] : [];
      if (!t) parts.push(element('p', 'No build team covers this place.'));
      else {
        parts.push(element('p', `Build team: ${t.name}`));
        if (t.address) parts.push(...copyRow('Server address', t.address));
        else parts.push(element('p', 'This team has not listed a server address.'));
        if (t.address && t.version) parts.push(element('p', `Minecraft ${t.version}`));
      }
    } catch (error) {
      if (this.place !== place) return;
      console.error(error);
      parts = [element('p', 'The build team could not be looked up right now.')];
    }
    team.replaceChildren(...parts);
  }
}
