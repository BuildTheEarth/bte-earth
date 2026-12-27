import {icon} from './icons';
import type {Found} from './search';

/** Adds a button that flies to a random build on the map. */
export async function setUpExplore(visit: (build: Found) => void): Promise<void> {
  let builds: Found[], last: Found | undefined;
  try {
    const response = await fetch('/api/showcase');
    if (!response.ok) throw new Error(`Showcase: ${response.status}`);
    builds = (await response.json()).results;
  } catch (error) {
    console.error(error); // the map is just as useful without
    setTimeout(() => setUpExplore(visit), 30_000);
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
}
