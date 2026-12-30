import type {PlayersLayer} from './players';
import {icon} from './icons';
import {Sheet} from './panel';

const FLAGS = import.meta.glob<string>('../../../node_modules/flag-icons/flags/4x3/??.svg', {query: '?url&no-inline', import: 'default', eager: true});
const FILTER_FROM = 9;
const names = new Intl.DisplayNames('en', {type: 'region'});

export const countryName = (code: string | undefined) => code ? names.of(code) ?? code : 'At sea';

/** The button and sheet with everyone who is online. Choosing somebody flies there. */
export class OnlineList {
  private readonly root = document.querySelector<HTMLElement>('#online')!;
  private readonly sheet: Sheet;
  private readonly title = document.createElement('h2');
  private readonly filter = document.createElement('input');
  private readonly list = document.createElement('ul');
  private readonly note = document.createElement('p');
  private readonly show = document.createElement('button');
  private readonly badge = document.createElement('b');
  private readonly rows = new Map<string, {row: HTMLLIElement; skin: string; country?: string; where: HTMLElement; flag: HTMLImageElement; face: HTMLCanvasElement}>();

  /** @param switchOn switches the layer on */
  constructor(private readonly players: PlayersLayer, visit: (name: string) => void, switchOn: () => void) {
    this.sheet = new Sheet(this.root, 'Players online', icon('players', 3), () => this.refresh());
    this.badge.ariaHidden = 'true';
    this.sheet.button.append(this.badge);
    this.filter.type = 'search';
    this.filter.placeholder = this.filter.ariaLabel = 'Find a player or country';
    this.filter.oninput = () => this.refresh();
    this.show.type = 'button';
    this.show.className = 'show';
    this.show.textContent = 'Show players';
    this.show.onclick = switchOn;
    this.list.onclick = event => {
      const name = (event.target as Element).closest<HTMLElement>('button')?.dataset.name;
      if (!name) return;
      visit(name);
      if (innerWidth <= 640) this.sheet.open(false); // it would cover the player
    };
    this.root.append(this.title, this.filter, this.list, this.note, this.show);
    players.onList = () => this.refresh();
    this.refresh();
  }

  get button(): HTMLButtonElement {
    return this.sheet.button;
  }

  refresh() {
    const {players} = this, known = players.known, count = players.markers.size;
    this.badge.textContent = known && count ? String(count) : '';
    this.sheet.button.ariaLabel = known ? `Players online: ${count}` : 'Players online';
    if (this.root.hidden) return;
    this.title.textContent = known && count ? `${count} ${count === 1 ? 'player' : 'players'} online` : 'Players online';
    this.show.hidden = players.enabled;
    const filtering = known && (count >= FILTER_FROM || !!this.filter.value);
    this.filter.hidden = !filtering;
    const wanted = filtering ? this.filter.value.trim().toLowerCase() : '';
    const all = [...players.markers].map(([name, m]) => ({name, country: m.country, skin: m.skin, place: countryName(m.country)}));
    const shown = all.filter(p => p.name.toLowerCase().includes(wanted) || p.place.toLowerCase().includes(wanted))
      .sort((a, b) => Number(!a.country) - Number(!b.country) || a.place.localeCompare(b.place) || a.name.localeCompare(b.name));
    this.note.textContent = !players.enabled ? 'Players are switched off.' : !known ? 'Who is online is not known right now. Trying again.' : !count ? 'Nobody is building right now. Players appear here when they join a BTE server.' : shown.length ? '' : 'No player or country with that name.';
    this.note.hidden = !this.note.textContent;
    for (const name of this.rows.keys()) if (!players.markers.has(name)) this.rows.delete(name);
    const rows = shown.map(p => this.row(p.name, p.skin, p.country, p.place));
    // only when somebody came, left or crossed a border, so that the list keeps still under the mouse
    if (rows.length !== this.list.children.length || rows.some((r, i) => this.list.children[i] !== r)) {
      const focused = document.activeElement instanceof HTMLElement && this.list.contains(document.activeElement) ? document.activeElement : undefined;
      this.list.replaceChildren(...rows);
      if (focused?.isConnected) focused.focus({preventScroll: true});
    }
  }

  private row(name: string, skin: string, country: string | undefined, place: string): HTMLLIElement {
    let known = this.rows.get(name);
    if (!known) {
      const row = document.createElement('li'), button = document.createElement('button'), text = document.createElement('span'), where = document.createElement('small'), flag = document.createElement('img'), face = document.createElement('canvas');
      button.type = 'button';
      button.dataset.name = name;
      face.width = face.height = 8;
      flag.alt = '';
      text.append(name, where);
      button.append(face, text, flag);
      row.append(button);
      this.rows.set(name, known = {row, skin: '-', country: '-', where, flag, face});
    }
    if (known.country !== country) {
      known.country = country;
      known.where.textContent = place;
      const flag = country && FLAGS[`../../../node_modules/flag-icons/flags/4x3/${country.toLowerCase()}.svg`];
      known.flag.hidden = !flag;
      if (flag) known.flag.src = flag;
    }
    if (known.skin !== skin) {
      known.skin = skin;
      const entry = known;
      void this.players.drawFace(skin, entry.face, () => entry.skin === skin);
    }
    return known.row;
  }
}
