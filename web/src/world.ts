import {PHONE} from './quality';
import {
  Cartesian3, Cesium3DTileset, CustomShader, LightingModel, TextureMagnificationFilter, TextureMinificationFilter, TextureUniform,
  UniformType, type Scene,
} from 'cesium';

export interface Manifest {
  version: number;
  textures: {uri: string; columns: number; rows: number; names: string};
  /** Address of a file with one colour for every cell on the planet. */
  overview: string;
  groups: Group[];
}

/** Up to 32 x 32 cells that are listed in one file. */
export interface Group {
  uri: string;
  center: [number, number];
  /** Kilometres from the center to the farthest cell. */
  radius: number;
}

interface Cell {id: string; uri: string; center: [number, number]}
interface Loaded {uri: string; position: Cartesian3; tileset: Cesium3DTileset}

/**
 * Merged faces repeat a texture many times, which an atlas cannot do by itself.
 * The shader looks up the right pixel in the right square, using smaller versions in the distance.
 */
function blockShader(manifest: Manifest) {
  return new CustomShader({
    lightingModel: LightingModel.UNLIT,
    uniforms: {
      u_blocks: {
        type: UniformType.SAMPLER_2D,
        value: new TextureUniform({
          url: `/tiles/${manifest.textures.uri}`,
          repeat: false,
          minificationFilter: TextureMinificationFilter.NEAREST_MIPMAP_NEAREST,
          magnificationFilter: TextureMagnificationFilter.NEAREST,
        }),
      },
    },
    fragmentShaderText: `
      void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
        vec2 uv = fsInput.attributes.texCoord_0 / (fsInput.attributes.color_0.a < 0.75 ? 32.0 : 256.0);
        int layer = int(fsInput.attributes.layer + 0.5);
        vec2 dx = dFdx(uv) * 16.0, dy = dFdy(uv) * 16.0;
        int lod = int(clamp(0.5 * log2(max(dot(dx, dx), dot(dy, dy))) + 0.5, 0.0, 4.0));
        int size = 16 >> lod;
        ivec2 square = ivec2(layer % ${manifest.textures.columns}, layer / ${manifest.textures.columns});
        ivec2 pixel = square * size + min(ivec2(fract(uv) * float(size)), size - 1);
        pixel.y = (${manifest.textures.rows} * size) - 1 - pixel.y; // Cesium loads images bottom-up
        vec4 texel = texelFetch(u_blocks, pixel, lod);
        material.diffuse = czm_srgbToLinear(texel.rgb * fsInput.attributes.color_0.rgb);
        material.alpha = texel.a;
      }`,
  });
}

/** Builds farther away than this many metres are only part of the picture on the ground. */
const RANGE = PHONE ? 12_000 : 25_000;
/** What was loaded stays until it is this much farther away, so that small moves do not load it again. */
const KEEP = 1.3;

/** The base layer: every converted Minecraft chunk near the camera. */
export class MinecraftWorld {
  readonly cells = new Map<string, Loaded>();
  private manifest?: Manifest;
  private readonly groups = new Map<string, Promise<Cell[]>>();
  private shader?: CustomShader;
  private texturesUri = '';
  private loading = 0;
  private running?: Promise<void>;
  private again = false;

  /** Allowed error in pixels: higher is coarser and faster. */
  detail = 6;

  constructor(private readonly scene: Scene) {}

  setDetail(pixels: number) {
    this.detail = pixels;
    for (const {tileset} of this.cells.values()) tileset.maximumScreenSpaceError = pixels;
  }

  /** How many files are still being loaded for the current view. */
  waiting(): number {
    let n = this.loading;
    for (const {tileset} of this.cells.values()) if (tileset.show) {
      const {numberOfPendingRequests, numberOfTilesProcessing} = (tileset as unknown as {statistics: {numberOfPendingRequests: number; numberOfTilesProcessing: number}}).statistics;
      n += numberOfPendingRequests + numberOfTilesProcessing;
    }
    return n;
  }

  /** Metres from the camera to a place on the ground. */
  distance([lon, lat]: [number, number]): number {
    return Cartesian3.distance(this.scene.camera.positionWC, Cartesian3.fromDegrees(lon, lat));
  }

  /** Looks for changes, then loads what is new near the camera. */
  async refresh(): Promise<Manifest> {
    const response = await fetch('/tiles/manifest.json');
    if (!response.ok) throw new Error(`World manifest: ${response.status}`);
    const manifest: Manifest = await response.json();
    if (manifest.textures.uri !== this.texturesUri) {
      this.shader = blockShader(manifest);
      this.texturesUri = manifest.textures.uri;
      for (const cell of this.cells.values()) cell.tileset.customShader = this.shader;
    }
    this.manifest = manifest;
    await this.update();
    return manifest;
  }

  /** Loads the cells near the camera and removes those far away. Call it whenever the camera moved. */
  update(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    return this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.load();
        } while (this.again);
      } finally {
        this.running = undefined;
      }
    })();
  }

  private group(uri: string): Promise<Cell[]> {
    let cells = this.groups.get(uri);
    if (!cells) {
      this.loading++;
      cells = fetch(`/tiles/${uri}`).then(async r => {
        if (!r.ok) throw new Error(`${uri}: ${r.status}`);
        return (await r.json()).cells as Cell[];
      }).finally(() => this.loading--);
      cells.catch(() => this.groups.delete(uri));
      this.groups.set(uri, cells);
    }
    return cells;
  }

  private async load() {
    const near = (this.manifest?.groups ?? []).filter(g => this.distance(g.center) < RANGE * KEEP + g.radius * 1000);
    const listed = (await Promise.all(near.map(g => this.group(g.uri)))).flat();
    for (const uri of this.groups.keys()) if (!near.some(g => g.uri === uri)) this.groups.delete(uri);

    const exists = new Set(listed.map(c => c.id));
    for (const [id, cell] of this.cells) if (!exists.has(id) || Cartesian3.distance(this.scene.camera.positionWC, cell.position) > RANGE * KEEP) {
      this.scene.primitives.remove(cell.tileset);
      this.cells.delete(id);
    }
    const changed = listed.filter(c => {
      const loaded = this.cells.get(c.id);
      return loaded ? loaded.uri !== c.uri : this.distance(c.center) < RANGE;
    });
    this.loading += changed.length;
    // one broken cell must not keep the others away; it is tried again at the next refresh
    const results = await Promise.allSettled(changed.map(c => this.show(c).finally(() => this.loading--)));
    const failed = results.find(r => r.status === 'rejected');
    if (failed) throw failed.reason;
  }

  private async show(c: Cell) {
    const tileset = await Cesium3DTileset.fromUrl(`/tiles/${c.uri}`, {
      maximumScreenSpaceError: this.detail, enableCollision: true,
      cacheBytes: (PHONE ? 64 : 384) * 1024 * 1024, maximumCacheOverflowBytes: (PHONE ? 64 : 512) * 1024 * 1024,
    });
    tileset.customShader = this.shader;
    const old = this.cells.get(c.id);
    this.scene.primitives.add(tileset);
    this.cells.set(c.id, {uri: c.uri, position: Cartesian3.fromDegrees(...c.center), tileset});
    if (!old) return;
    // keep showing the old version until the new one is ready
    let done = false;
    const swap = () => {
      if (!done) this.scene.primitives.remove(old.tileset);
      done = true;
    };
    tileset.initialTilesLoaded.addEventListener(swap);
    setTimeout(swap, 10_000);
  }
}
