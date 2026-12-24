import {Credit, CustomHeightmapTerrainProvider, Event, WebMercatorTilingScheme, type ImageryProvider} from 'cesium';

const SIZE = 256, SAMPLES = 65, MAX_LEVEL = 14;
/** The globe sits slightly below the real ground so it never shows through the 3D tiles. */
const SINK = 4;
const tilingScheme = new WebMercatorTilingScheme();
const heights = new Map<string, Promise<Float32Array>>();

function loadHeights(x: number, y: number, z: number): Promise<Float32Array> {
  const key = `${z}/${x}/${y}`;
  let result = heights.get(key);
  if (!result) {
    result = decode(key);
    result.catch(() => heights.delete(key));
    heights.set(key, result);
    if (heights.size > 200) heights.delete(heights.keys().next().value!);
  }
  return result;
}

async function decode(key: string): Promise<Float32Array> {
  const response = await fetch(`/elevation/${key}.png`);
  if (!response.ok) throw new Error(`Elevation ${key}: ${response.status}`);
  const image = await createImageBitmap(await response.blob(), {colorSpaceConversion: 'none', premultiplyAlpha: 'none'});
  const context = new OffscreenCanvas(SIZE, SIZE).getContext('2d', {willReadFrequently: true})!;
  context.drawImage(image, 0, 0);
  const {data} = context.getImageData(0, 0, SIZE, SIZE);
  const out = new Float32Array(SIZE * SIZE);
  for (let i = 0; i < out.length; i++) out[i] = data[i * 4] * 256 + data[i * 4 + 1] + data[i * 4 + 2] / 256 - 32768;
  return out;
}

export function createTerrain() {
  const provider = new CustomHeightmapTerrainProvider({
    width: SAMPLES, height: SAMPLES, tilingScheme,
    credit: new Credit('Elevation: Mapzen terrain tiles'),
    callback: async (x, y, level) => {
      const source = await loadHeights(x, y, level);
      const out = new Float32Array(SAMPLES * SAMPLES);
      for (let r = 0; r < SAMPLES; r++) for (let c = 0; c < SAMPLES; c++) {
        const px = Math.round(c * (SIZE - 1) / (SAMPLES - 1)), py = Math.round(r * (SIZE - 1) / (SAMPLES - 1));
        out[r * SAMPLES + c] = Math.max(source[py * SIZE + px], 0) - SINK;
      }
      return out;
    },
  });
  // No finer data exists; without this Cesium would keep asking for deeper tiles.
  provider.getTileDataAvailable = (_x, _y, level) => level <= MAX_LEVEL;
  return provider;
}

/** Placeholder for the baked Minecraft-style Earth: block colours chosen from elevation alone. */
export class BlockEarthImagery {
  readonly tilingScheme = tilingScheme;
  readonly rectangle = tilingScheme.rectangle;
  readonly tileWidth = SIZE;
  readonly tileHeight = SIZE;
  readonly minimumLevel = 0;
  readonly maximumLevel = MAX_LEVEL;
  readonly errorEvent = new Event();
  readonly hasAlphaChannel = false;
  readonly credit = undefined;
  readonly proxy = undefined;
  readonly tileDiscardPolicy = undefined;
  getTileCredits() { return []; }
  pickFeatures() { return undefined; }

  async requestImage(x: number, y: number, level: number): Promise<HTMLCanvasElement> {
    const h = await loadHeights(x, y, level);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIZE;
    const context = canvas.getContext('2d')!, image = context.createImageData(SIZE, SIZE);
    const metres = 156543 / 2 ** level;
    for (let i = 0; i < h.length; i++) {
      const px = i % SIZE, py = i >> 8, height = h[i];
      const [r, g, b] = height <= 0 ? [52, 84, 168] : height < 2 ? [219, 207, 163] : height < 1700 ? [107, 158, 72] : height < 2600 ? [126, 126, 126] : [240, 246, 248];
      const slope = height <= 0 ? 0 : (height - h[Math.max(0, py - 1) * SIZE + Math.max(0, px - 1)]) / metres;
      const grain = ((Math.imul(px * 374761393 + py * 668265263, 1274126177) >>> 24) / 255 - 0.5) * 0.1;
      const light = 1 + Math.max(-0.35, Math.min(0.25, slope * 2)) + grain;
      image.data.set([r * light, g * light, b * light, 255], i * 4);
    }
    context.putImageData(image, 0, 0);
    return canvas;
  }
}

export const createImagery = () => new BlockEarthImagery() as unknown as ImageryProvider;
