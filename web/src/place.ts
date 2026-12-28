import {Cartesian3, Cartographic, Color, PointPrimitiveCollection, type PointPrimitive, type Scene} from 'cesium';
import {behindPlanet} from './horizon';
import {icon} from './icons';
import {pool} from './jobs';
import type {MinecraftWorld} from './world';

export interface Place {
  lon: number;
  lat: number;
  height?: number;
  name?: string;
  detail?: string;
  type?: string;
  /** The id of a selected area in OpenStreetMap. It has an outline instead of a marker. */
  osm?: string;
  /** For a warp: what players type to get there. */
  command?: string;
  area?: boolean;
}
interface Answer {team: {name: string; address: string; version: string} | null; claim: {name: string; finished: boolean} | null}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.textContent = text;
  if (className) e.className = className;
  return e;
}

/** A button that shows a text and copies it. Where the browser does not allow copying, the text is selected instead. */
function copyButton(what: string, text: string): HTMLButtonElement {
  const button = element('button', '', 'copy'), shown = element('span', text), note = element('em');
  let picture = icon('copy'), timer = 0;
  button.type = 'button';
  button.ariaLabel = `Copy ${what}: ${text}`;
  note.role = 'status';
  button.append(shown, note, picture);
  const change = (name: 'copy' | 'check', words: string) => {
    const next = icon(name);
    picture.replaceWith(next);
    picture = next;
    note.textContent = words;
  };
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      change('check', 'Copied');
    } catch {
      getSelection()?.selectAllChildren(shown);
      change('copy', 'Selected');
    }
    clearTimeout(timer);
    timer = window.setTimeout(() => change('copy', ''), 2000);
  };
  return button;
}

/** Marks one place and tells how to get there in the game. On phones it is a sheet that can be swiped away. */
export class PlaceCard {
  place?: Place;
  private readonly card = document.querySelector<HTMLElement>('#place')!;
  private readonly marker: PointPrimitive;

  /**
   * @param onChange called when a place is selected or closed
   * @param isMarked whether something else already marks the place
   */
  constructor(scene: Scene, world: MinecraftWorld, private readonly onChange: () => void, isMarked: () => boolean) {
    this.marker = scene.primitives.add(new PointPrimitiveCollection()).add({
      show: false, pixelSize: 14, color: Color.fromCssColorString('#ff5a4f'), outlineColor: Color.WHITE, outlineWidth: 4, disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
    scene.preRender.addEventListener(() => {
      if (!this.place) return;
      if (this.place.height === undefined) {
        // a searched or shared place: put the marker on the ground as soon as that is loaded
        const p = this.place, at = Cartographic.fromDegrees(p.lon, p.lat), ground = world.getHeight(at) ?? scene.globe.getHeight(at);
        this.marker.position = Cartesian3.fromDegrees(p.lon, p.lat, ground ?? 0);
      }
      this.marker.show = !this.place.area && !isMarked() && !behindPlanet(scene.camera.positionWC, this.marker.position);
    });
    addEventListener('keydown', event => {
      if (event.key === 'Escape' && !(event.target instanceof HTMLInputElement)) this.close();
    });
    this.makeSwipeable();
  }

  /** Where the sheet starts if it covers the bottom of the map, as on phones. */
  get coversFrom(): number | undefined {
    return !this.card.hidden && getComputedStyle(this.card).position === 'fixed' ? this.card.offsetTop : undefined;
  }

  get position(): Cartesian3 {
    return this.marker.position;
  }

  private makeSwipeable() {
    let from = 0, moved = 0, dragging = false;
    this.card.addEventListener('pointerdown', event => {
      if (this.coversFrom === undefined || !(event.target as Element).closest('.handle, header')) return;
      dragging = true;
      from = event.clientY;
      moved = 0;
      this.card.setPointerCapture(event.pointerId);
      this.card.classList.add('dragging');
    });
    this.card.addEventListener('pointermove', event => {
      if (!dragging) return;
      moved = Math.max(0, event.clientY - from);
      this.card.style.transform = `translateY(${moved}px)`;
    });
    const end = (event: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      this.card.classList.remove('dragging');
      this.card.style.transform = '';
      if (event.type === 'pointerup' && moved > 70) this.close();
    };
    this.card.addEventListener('pointerup', end);
    this.card.addEventListener('pointercancel', end);
  }

  close() {
    if (!this.place) return;
    this.place = undefined;
    this.marker.show = false;
    this.card.hidden = true;
    this.onChange();
  }

  private async share(button: HTMLButtonElement, title: string) {
    this.onChange(); // the camera may still be moving
    if (canShare) return navigator.share({title: `${title} on BTE Earth`, url: location.href}).catch(() => {}); // closed without sharing
    const words = button.lastChild!;
    try {
      await navigator.clipboard.writeText(location.href);
      words.textContent = 'Link copied';
    } catch {
      words.textContent = 'Copy the link from the address bar';
    }
    setTimeout(() => words.textContent = 'Copy link', 2500);
  }

  async show(place: Place) {
    this.place = place;
    this.marker.position = Cartesian3.fromDegrees(place.lon, place.lat, place.height ?? 0);
    this.onChange();
    const lat = place.lat.toFixed(6), lon = place.lon.toFixed(6);
    const close = element('button', '', 'close'), header = element('header'), title = element('h2', place.name ?? 'Selected place'), content = element('div', '', 'content');
    close.type = 'button';
    close.ariaLabel = 'Close';
    close.append(icon('close'));
    close.onclick = () => this.close();
    header.append(title, element('p', [place.type, place.detail].filter(Boolean).join(' · ') || `${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}`));
    const team = element('div', '', 'team');
    team.ariaLive = 'polite';
    team.append(element('p', 'Looking up the build team'));
    const share = element('button', '', 'share');
    share.type = 'button';
    share.append(icon(canShare ? 'share' : 'copy'), canShare ? 'Share' : 'Copy link');
    share.onclick = () => this.share(share, title.textContent!);
    const teleport = copyButton('teleport command', place.command ?? `/tpll ${lat} ${lon}`);
    content.append(header, team, element('h3', 'Teleport there in Minecraft'), teleport, share);
    this.card.replaceChildren(element('div', '', 'handle'), close, content);
    this.card.hidden = false;
    if (!place.area) void pool.run({kind: 'chunks', lon: place.lon, lat: place.lat}, 0, 0, -1).then(real => {
      if (!real && this.place === place) header.append(element('p', 'No build team has sent this place to the map yet. The ground here is made from map data.', 'made'));
    }).catch(error => console.error(error));
    let parts: HTMLElement[];
    try {
      const response = await fetch(`/api/place?lon=${lon}&lat=${lat}`, {signal: AbortSignal.timeout(30_000)});
      if (!response.ok) throw new Error(`Place: ${response.status}`);
      const {team: t, claim}: Answer = await response.json();
      if (this.place !== place) return;
      if (claim?.name && !place.name) title.textContent = claim.name;
      if (claim) header.append(element('p', claim.finished ? 'Finished' : 'Being built', `state${claim.finished ? ' finished' : ''}`));
      if (!t) parts = [element('p', 'No build team covers this place.')];
      else if (!t.address) parts = [element('p', `This is ${t.name}'s area. They have not listed a server address.`)];
      else {
        const heading = element('h3', `Join ${t.name}`);
        if (t.version) heading.append(' ', element('small', `Minecraft ${t.version}`));
        parts = [heading, copyButton('server address', t.address)];
      }
    } catch (error) {
      if (this.place !== place) return;
      console.error(error);
      parts = [element('p', 'The build team could not be looked up. Select the place again to retry.')];
    }
    team.replaceChildren(...parts);
  }
}

/** Phones have a share menu that people know; on computers a copied link is quicker. */
const canShare = 'share' in navigator && matchMedia('(pointer: coarse)').matches;
