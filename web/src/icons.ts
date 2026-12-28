/** Icons are drawn as pixels, one letter per pixel, so they match the blocks. A # takes the colour of the text around it. */
const COLOURS: Record<string, string> = {
  '#': 'currentColor', w: '#3f76e4', W: '#6fa0ff', g: '#6fb344', G: '#4f8a2f', y: '#ffc93c', Y: '#e09a1a', b: '#8a5a33', B: '#63401f',
  s: '#e0a878', e: '#26324f', m: '#a8623f', r: '#ff5a4f', c: '#ffffff', o: '#2a1846', O: '#46307a', p: '#9a45f0', P: '#d29bff', k: '#98a2b3', K: '#7c8698',
};
const ICONS = {
  warps: ['.oOoooooOoo.', '.oooOoooooo.', '.oOPppPppoo.', '.oopPppPpOo.', '.oopppPppoo.', '.oOPppppPoo.', '.oopPpppPoo.', '.ooppPpppOo.', '.oOpppPpPoo.', '.ooPppppPoo.', '.oooooOoooo.', '.oOooooooOo.'],
  globe: ['....wwwwww....', '..wWWggwwwww..', '.wWggggggwwww.', '.wgggggggwwgw.', 'wWggggggwwwggw', 'wWwgggwwwwgGGw', 'wwwwgwwwwwwGGw', 'wwwwwggwwwwwGw', 'wwwwggggwwwwww', 'wwwwgggGwwwwww', '.wwwwgGGwwwww.', '.wwwwgGwwwwww.', '..wwwwGwwwww..', '....wwwwww....'],
  claims: ['..byy.......', '..byyyyy....', '..byyyyyyyy.', '..byyyyyyyy.', '..bYyyyyyy..', '..bYYYyyyyy.', '..b..YYYYYY.', '..b.........', '..B.........', '..B.........', '.gggggg.....', 'gGggGgggg...'],
  ground: ['.gggggggggg.', 'gggGgggggGgg', 'ggggggGggggg', 'gGggGgggGggg', 'GgGbGGgbGgGG', 'bbbbbGbbbbbb', 'bBbbbbbbBbbb', 'bbbbBbbbbbbb', 'bbbbbbbbbbBb', 'bbBbbbBbbbbb', 'bbbbbbbbbbbb', '.bbbBbbbbBb.'],
  roads: ['gggggkkggggg', 'gggGkkkkgggg', 'ggggkcckgggg', 'gGgkkcckkggg', 'gggkkkkkkgGg', 'ggGkkkkkkggg', 'ggkkkcckkkgg', 'ggkkkcckkkgg', 'gGkkkcckkkgg', 'gkkkkkkkkkkG', 'gkkkkcckkkkg', 'KkkkkcckkkkK'],
  borders: ['............', '.rr..rr..rr.', '.r........r.', '......g.....', '.r..gggg..r.', '.r.ggggGg.r.', '...ggGGgg...', '.r..gGgg..r.', '.r...gg...r.', '............', '.rr..rr..rr.', '............'],
  players: ['.yyyyyy.', 'yyyYYyyy', 'yyyYYyyy', 'YYYYYYYY', 'ssssssss', 'scessecs', 'ssssssss', 'ssmmmmss'],
  layers: ['.....##.....', '...######...', '.##########.', '############', '.##########.', '#..######..#', '###..##..###', '.####..####.', '#..######..#', '###..##..###', '.####..####.', '...######...'],
  town: ['.....r......', '....rrr.....', '...rrrrr....', '..rrrrrrrYY.', '..sssssssYYY', '..swwswwsbbb', '..swwswwsbwb', '..sssssssbbb', '..ssBBswwbwb', '..ssBBswwbbb', '..ssBBsssbbb', 'gggggggggggg'],
  pin: ['...rrrrrr...', '..rrrrrrrr..', '..rrrccrrr..', '..rrccccrr..', '..rrccccrr..', '..rrrccrrr..', '..rrrrrrrr..', '...rrrrrr...', '....rrrr....', '....rrrr....', '.....rr.....', '.....rr.....'],
  clock: ['...kkkkkk...', '..k......k..', '.k...kk...k.', 'k....kk....k', 'k....kk....k', 'k....kk....k', 'k....kkkk..k', 'k....kkkk..k', 'k..........k', '.k........k.', '..k......k..', '...kkkkkk...'],
  dice: ['.rrrrrrrrrr.', 'rrrrrrrrrrrr', 'rrccrrrrccrr', 'rrccrrrrccrr', 'rrrrrrrrrrrr', 'rrrrrccrrrrr', 'rrrrrccrrrrr', 'rrrrrrrrrrrr', 'rrccrrrrccrr', 'rrccrrrrccrr', 'mmmmmmmmmmmm', '.mmmmmmmmmm.'],
  search: ['..####....', '.######...', '##....##..', '##....##..', '##....##..', '##....##..', '.######...', '..######..', '......###.', '.......###'],
  close: ['##....##', '###..###', '.######.', '..####..', '..####..', '.######.', '###..###', '##....##'],
  plus: ['...##...', '...##...', '...##...', '########', '########', '...##...', '...##...', '...##...'],
  minus: ['........', '........', '........', '########', '########', '........', '........', '........'],
  copy: ['#######...', '#.....#...', '#.....#...', '#..#######', '#..#.....#', '#..#.....#', '####.....#', '...#.....#', '...#.....#', '...#######'],
  check: ['..........', '........##', '.......###', '......###.', '##...###..', '###.###...', '.#####....', '..###.....', '...#......', '..........'],
  share: ['....##....', '...####...', '..######..', '....##....', '....##....', '##..##..##', '##..##..##', '##......##', '##########', '##########'],
  locate: ['.....##.....', '.....##.....', '...######...', '..##....##..', '..#......#..', '###..##..###', '###..##..###', '..#......#..', '..##....##..', '...######...', '.....##.....', '.....##.....'],
  compass: ['....rr....', '....rr....', '...rrrr...', '...rrrr...', '..rrrrrr..', '..rrrrrr..', '..cccccc..', '..cccccc..', '...cccc...', '...cccc...', '....cc....', '....cc....'],
} satisfies Record<string, string[]>;
export type IconName = keyof typeof ICONS;

/** The pixels of an icon, for drawing on a canvas. */
export function iconPixels(name: IconName): {x: number; y: number; color: string}[] {
  return (ICONS[name] as string[]).flatMap((row, y) => [...row].flatMap((c, x) => c === '.' ? [] : {x, y, color: COLOURS[c]}));
}

export function iconSvg(name: IconName, scale = 2): string {
  const rows: string[] = ICONS[name], paths = new Map<string, string>();
  rows.forEach((row, y) => {
    for (const run of row.matchAll(/([^.])\1*/g)) paths.set(run[1], `${paths.get(run[1]) ?? ''}M${run.index} ${y}h${run[0].length}v1h-${run[0].length}z`);
  });
  const w = rows[0].length, h = rows.length;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w * scale}" height="${h * scale}" shape-rendering="crispEdges" aria-hidden="true">${[...paths].map(([c, d]) => `<path fill="${COLOURS[c]}" d="${d}"/>`).join('')}</svg>`;
}

export function icon(name: IconName, scale?: number): Element {
  const box = document.createElement('template');
  box.innerHTML = iconSvg(name, scale);
  return box.content.firstElementChild!;
}
