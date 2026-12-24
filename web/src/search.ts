export interface Found {name?: string; detail?: string; kind?: 'place' | 'claim'; lon: number; lat: number; size: number}

/** Reads "50.85, 4.35", "50.85 4.35", "50.85N 4.35E" and "/tpll 50.85 4.35 [height]". Latitude comes first, as in the game. */
export function parseCoordinates(text: string): Found | undefined {
  const m = /^\s*(?:\/?tpll\s+)?(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([NS])?\s*(?:,\s*|\s+|(?<=[NS°])\s*)(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([EW])?(?:[\s,]+-?\d+(?:\.\d+)?)?\s*$/i.exec(text);
  if (!m) return undefined;
  const lat = Number(m[1]) * (m[2]?.toUpperCase() === 'S' ? -1 : 1), lon = Number(m[3]) * (m[4]?.toUpperCase() === 'W' ? -1 : 1);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? {lat, lon, size: 300} : undefined;
}

export function setUpSearch(choose: (found: Found) => void) {
  const clear = document.querySelector<HTMLButtonElement>('#clear')!;
  const input = document.querySelector<HTMLInputElement>('#search input')!;
  const list = document.querySelector<HTMLUListElement>('#results')!, note = document.querySelector<HTMLElement>('#search-note')!;
  let results: Found[] = [], active = -1, timer = 0, request: AbortController | undefined;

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
  const pick = (found: Found) => {
    stop();
    open(false);
    say('');
    if (found.name) input.value = found.name;
    clear.hidden = !input.value;
    input.blur(); // also puts away the keyboard on phones
    choose(found);
  };
  const stop = () => {
    clearTimeout(timer);
    request?.abort();
    request = undefined;
  };
  const show = (found: Found[]) => {
    results = found;
    list.replaceChildren(...found.map((r, i) => {
      const li = document.createElement('li'), detail = document.createElement('small');
      li.id = `result-${i}`;
      li.role = 'option';
      li.append(r.name ?? `${r.lat}, ${r.lon}`, detail);
      detail.textContent = r.kind === 'claim' ? ['Claim', r.detail].filter(Boolean).join(' in ') : r.kind === 'place' ? r.detail ?? '' : 'Go to these coordinates';
      li.onpointerdown = event => event.preventDefault(); // keeps the list open until the click
      li.onclick = () => pick(r);
      return li;
    }));
    open(found.length > 0);
    highlight(found.length ? 0 : -1);
  };

  /** @returns whether the answer is for what is in the box now */
  async function search(): Promise<boolean> {
    stop();
    const text = input.value.trim(), coordinates = parseCoordinates(text);
    say('');
    if (coordinates || !text) {
      show(coordinates ? [coordinates] : []);
      return true;
    }
    const mine = request = new AbortController();
    try {
      const response = await fetch(`/api/search?q=${encodeURIComponent(text)}`, {signal: mine.signal});
      if (!response.ok) throw new Error(`Search: ${response.status}`);
      const answer: {results: Found[]} = await response.json();
      if (request !== mine) return false;
      show(answer.results);
      if (!answer.results.length) say(`Nothing found for “${text}”. Try a town, a claim name or coordinates.`);
      request = undefined;
      return true;
    } catch (error) {
      if (request !== mine) return false; // replaced by a newer search
      request = undefined;
      console.error(error);
      show([]);
      say('Search is not available right now. Try again in a moment.');
      return false;
    }
  }

  let shownFor = '';
  const run = async () => {
    const text = input.value;
    const current = await search();
    if (current) shownFor = text;
    return current;
  };
  input.oninput = () => {
    clear.hidden = !input.value;
    stop();
    timer = window.setTimeout(run, 200);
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
    if (results.length && input.value === shownFor) open(true);
  };
  input.onblur = () => open(false);
  input.onkeydown = async event => {
    if (event.isComposing) return;
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && results.length) {
      event.preventDefault();
      if (list.hidden) open(true);
      else highlight((active + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      // someone who types fast wants the result for the whole text, not for the last shown part
      if (input.value !== shownFor && !await run()) return;
      if (results[active]) pick(results[active]);
    } else if (event.key === 'Escape') {
      if (list.hidden) empty();
      open(false);
    }
  };
}
