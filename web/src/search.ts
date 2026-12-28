import {icon, type IconName} from './icons';

export interface Found {
  name?: string;
  detail?: string;
  /** An area, street or spot comes from the full search, a player or warp from the map itself. */
  kind?: 'place' | 'claim' | 'area' | 'street' | 'spot' | 'player' | 'warp';
  /** Such as "Region" or "Museum". */
  type?: string;
  osm?: string;
  box?: [number, number, number, number];
  lon: number;
  lat: number;
  size: number;
}

/** Reads "50.85, 4.35", "50.85 4.35", "50.85N 4.35E" and "/tpll 50.85 4.35 [height]". Latitude comes first, as in the game. */
export function parseCoordinates(text: string): Found | undefined {
  const m = /^\s*(?:\/?tpll\s+)?(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([NS])?\s*(?:,\s*|\s+|(?<=[NS°])\s*)(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([EW])?(?:[\s,]+-?\d+(?:\.\d+)?)?\s*$/i.exec(text);
  if (!m) return undefined;
  const lat = Number(m[1]) * (m[2]?.toUpperCase() === 'S' ? -1 : 1), lon = Number(m[3]) * (m[4]?.toUpperCase() === 'W' ? -1 : 1);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? {lat, lon, size: 300} : undefined;
}

const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The name, with the part that was typed in bold. */
function marked(name: string, typed: string): (string | HTMLElement)[] {
  const letters = Array.from(name.normalize('NFC')), at = letters.map(plain), words = plain(typed.trim());
  for (let from = 0; words && from < letters.length; from++) {
    if (from && /[\p{L}\p{N}]/u.test(letters[from - 1])) continue; // only from the start of a word
    let text = '', to = from;
    while (to < letters.length && text.length < words.length) text += at[to++];
    if (!text.startsWith(words)) continue;
    const bold = document.createElement('strong');
    bold.textContent = letters.slice(from, to).join('');
    return [letters.slice(0, from).join(''), bold, letters.slice(to).join('')];
  }
  return [name];
}

const RECENT = 'recent-searches', MOST_RECENT = 6;
/** What was chosen before, kept in this browser only. */
function recent(): Found[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT) ?? '[]');
    return Array.isArray(list) ? list.filter(r => typeof r?.name === 'string' && Number.isFinite(r.lon) && Number.isFinite(r.lat) && Number.isFinite(r.size)).slice(0, MOST_RECENT) : [];
  } catch {
    return [];
  }
}
function remember(found: Found) {
  if (!found.name || found.kind === 'player' || found.kind === 'warp') return;
  try {
    localStorage.setItem(RECENT, JSON.stringify([found, ...recent().filter(r => r.name !== found.name || r.detail !== found.detail)].slice(0, MOST_RECENT)));
  } catch {
    // private windows may not allow it
  }
}

interface Options {
  choose(found: Found): void;
  /** Players online whose name fits. */
  players(text: string): Found[];
  /** Warps whose name fits. */
  warps(text: string): Found[];
  /** Where the visitor looks, if that is close enough to matter. */
  near(): {lon: number; lat: number} | undefined;
}
/** A line in the list: something to go to, or the offer to search everywhere. */
type Row = Found | 'everywhere' | 'forget';

/**
 * Suggests towns, regions, claims, warps and players from our own list while typing. Streets, addresses and everything else come from
 * OpenStreetMap's search, which may only be asked when the visitor wants it.
 */
export function setUpSearch({choose, players, warps, near}: Options) {
  const clear = document.querySelector<HTMLButtonElement>('#clear')!;
  const input = document.querySelector<HTMLInputElement>('#search input')!;
  const list = document.querySelector<HTMLUListElement>('#results')!, note = document.querySelector<HTMLElement>('#search-note')!;
  let results: Row[] = [], active = -1, timer = 0, request: AbortController | undefined, shownFor = '';

  const say = (text: string) => {
    note.textContent = text;
    note.hidden = !text;
  };
  const open = (show: boolean) => {
    list.hidden = !show;
    input.setAttribute('aria-expanded', String(show));
    if (!show) input.removeAttribute('aria-activedescendant');
  };
  const highlight = (i: number) => {
    active = i;
    [...list.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === i)));
    list.children[i]?.scrollIntoView({block: 'nearest'});
    if (i >= 0) input.setAttribute('aria-activedescendant', `result-${i}`);
  };
  const stop = () => {
    clearTimeout(timer);
    request?.abort();
    request = undefined;
  };
  const pick = (row: Row) => {
    if (row === 'everywhere') return void everywhere();
    if (row === 'forget') {
      localStorage.removeItem(RECENT);
      return show([]);
    }
    stop();
    open(false);
    say('');
    if (row.name) input.value = row.name;
    shownFor = '';
    clear.hidden = !input.value;
    input.blur(); // also puts away the keyboard on phones
    remember(row);
    choose(row);
  };
  const looks = (r: Found): IconName => r.kind === 'claim' ? 'claims' : r.kind === 'player' ? 'players' : r.kind === 'warp' ? 'warps' : r.kind === 'street' ? 'roads' : r.kind === 'area' || r.type ? r.kind === 'spot' ? 'pin' : 'borders' : r.kind === 'place' ? 'town' : 'pin';
  const show = (rows: Row[], old = false) => {
    results = rows;
    const typed = input.value;
    list.replaceChildren(...rows.map((r, i) => {
      const li = document.createElement('li'), text = document.createElement('span'), detail = document.createElement('small');
      li.id = `result-${i}`;
      li.role = 'option';
      const sign = (name: IconName) => icon(name, name === 'players' ? 2.5 : 1.7);
      if (r === 'everywhere') {
        li.className = 'more';
        const words = document.createElement('strong');
        words.textContent = typed.trim();
        text.append('Search everywhere for ', words, detail);
        detail.textContent = 'Streets, addresses, buildings and more';
        li.append(sign('search'), text);
      } else if (r === 'forget') {
        li.className = 'forget';
        text.append('Clear recent searches');
        li.append(text);
      } else {
        text.append(...old ? [r.name ?? ''] : marked(r.name ?? `${r.lat}, ${r.lon}`, typed), detail);
        detail.textContent = r.kind === 'claim' ? ['Claim', r.detail].filter(Boolean).join(' in ') : r.kind === 'warp' ? 'Warp' : r.kind === 'player' ? ['Online now', r.detail].filter(Boolean).join(' · ') : r.name ? r.type ? [r.type, r.detail].filter(Boolean).join(' · ') : r.detail ?? '' : 'Go to these coordinates';
        li.append(sign(old ? 'clock' : looks(r)), text);
      }
      li.onpointerdown = event => event.preventDefault(); // keeps the list open until the click
      li.onclick = () => pick(r);
      return li;
    }));
    open(rows.length > 0);
    highlight(rows.length && !old ? 0 : -1);
  };
  const ask = async (address: string): Promise<Found[] | undefined> => {
    const mine = request = new AbortController();
    try {
      const response = await fetch(address, {signal: mine.signal});
      if (!response.ok) throw Object.assign(new Error(`Search: ${response.status}`), {status: response.status});
      const answer: {results: Found[]} = await response.json();
      if (request !== mine) return undefined;
      request = undefined;
      return answer.results;
    } catch (error) {
      if (request !== mine) return undefined; // replaced by a newer search
      request = undefined;
      console.error(error);
      open(false);
      results = [];
      say((error as {status?: number}).status === 503 ? 'Many people are searching right now. Try again in a few seconds.' : 'Search is not available right now. Try again in a moment.');
      return undefined;
    }
  };

  /** Our own list. @returns whether the answer is for what is in the box now */
  async function search(): Promise<boolean> {
    stop();
    const text = input.value.trim(), coordinates = parseCoordinates(text);
    say('');
    if (coordinates || !text) {
      show(coordinates ? [coordinates] : []);
      return true;
    }
    const found = await ask(`/api/search?q=${encodeURIComponent(text)}`);
    if (!found) return false;
    show([...players(text).slice(0, 3), ...warps(text).slice(0, 3), ...found.slice(0, 6), 'everywhere']);
    return true;
  }

  /** The whole of OpenStreetMap. */
  async function everywhere() {
    stop();
    const text = input.value.trim(), at = near();
    if (!text) return;
    open(false);
    say('Searching…');
    const found = await ask(`/api/find?${new URLSearchParams({q: text, ...at && {lon: String(Math.round(at.lon)), lat: String(Math.round(at.lat))}})}`);
    if (!found) return;
    say(found.length ? '' : `Nothing found for “${text}”. Try another spelling, or add the name of the town.`);
    shownFor = input.value;
    if (found.length === 1) pick(found[0]);
    else if (document.activeElement === input) show(found);
    else results = [];
  }

  const run = async () => {
    const text = input.value;
    const current = await search();
    if (current) shownFor = text;
    return current;
  };
  const showRecent = () => {
    const old = recent();
    if (old.length) show([...old, 'forget'], true);
  };
  input.oninput = () => {
    clear.hidden = !input.value;
    stop();
    if (input.value.trim()) timer = window.setTimeout(run, 150);
    else {
      say('');
      show([]);
      showRecent();
    }
  };
  const empty = () => {
    input.value = '';
    clear.hidden = true;
    stop();
    show([]);
    say('');
  };
  clear.onclick = () => {
    empty();
    input.focus();
  };
  addEventListener('keydown', event => {
    if (event.key !== '/' || event.target instanceof HTMLInputElement) return;
    event.preventDefault();
    input.focus();
  });
  input.onfocus = () => {
    input.select();
    if (!input.value) showRecent();
    else if (results.length && input.value === shownFor) open(true);
  };
  input.onblur = () => open(false);
  input.onkeydown = async event => {
    if (event.isComposing) return;
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && results.length) {
      event.preventDefault();
      if (list.hidden) open(true);
      else highlight(active < 0 ? event.key === 'ArrowDown' ? 0 : results.length - 1 : (active + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      // someone who types fast wants the result for the whole text, not for the last shown part
      if (input.value.trim() && input.value !== shownFor && !await run()) return;
      if (results[active]) pick(results[active]);
    } else if (event.key === 'Escape') {
      if (list.hidden) empty();
      open(false);
    }
  };
}
