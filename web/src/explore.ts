import {icon} from './icons';
import type {Found} from './search';

/** A button that flies to a random build on the map, shown under the search box while the whole planet is in view. */
export function setUpExplore(visit: (build: Found) => void): () => void {
  let asked = false, last: Found | undefined;
  /** Call it when the planet comes into view. */
  return async () => {
    if (asked) return;
    asked = true;
    let builds: Found[];
    try {
      const response = await fetch('/api/showcase');
      if (!response.ok) throw new Error(`Showcase: ${response.status}`);
      builds = (await response.json()).results;
    } catch (error) {
      console.error(error); // the map is just as useful without
      setTimeout(() => asked = false, 30_000);
      return;
    }
    if (!builds.length) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.append(icon('dice', 1.5), 'Random build');
    button.onclick = () => {
      const others = builds.length > 1 ? builds.filter(b => b !== last) : builds; // never the same one twice in a row
      visit(last = others[Math.floor(Math.random() * others.length)]);
    };
    document.querySelector('#places')!.append(button);
  };
}
