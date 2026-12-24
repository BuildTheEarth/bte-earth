import {PHONE} from './quality';
import {
  Cesium3DTileset, CustomShader, LightingModel, TextureMagnificationFilter, TextureMinificationFilter, TextureUniform,
  UniformType, type Scene,
} from 'cesium';

export interface Manifest {
  version: number;
  textures: {uri: string; columns: number; rows: number; names: string};
  cells: {id: string; uri: string; center: [number, number]}[];
}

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

/** The base layer: every converted Minecraft chunk. */
export class MinecraftWorld {
  readonly cells = new Map<string, {uri: string; tileset: Cesium3DTileset}>();
  private shader?: CustomShader;
  private texturesUri = '';

  /** Allowed error in pixels: higher is coarser and faster. */
  detail = 6;

  constructor(private readonly scene: Scene) {}

  setDetail(pixels: number) {
    this.detail = pixels;
    for (const {tileset} of this.cells.values()) tileset.maximumScreenSpaceError = pixels;
  }

  /** How many tiles are still being loaded for the current view. */
  waiting(): number {
    let n = 0;
    for (const {tileset} of this.cells.values()) if (tileset.show) {
      const {numberOfPendingRequests, numberOfTilesProcessing} = (tileset as unknown as {statistics: {numberOfPendingRequests: number; numberOfTilesProcessing: number}}).statistics;
      n += numberOfPendingRequests + numberOfTilesProcessing;
    }
    return n;
  }

  /** Loads the world, or swaps only the cells that changed since the last call. */
  async refresh(): Promise<Manifest> {
    const response = await fetch('/tiles/manifest.json');
    if (!response.ok) throw new Error(`World manifest: ${response.status}`);
    const manifest: Manifest = await response.json();
    if (manifest.textures.uri !== this.texturesUri) {
      this.shader = blockShader(manifest);
      this.texturesUri = manifest.textures.uri;
      for (const cell of this.cells.values()) cell.tileset.customShader = this.shader;
    }
    const wanted = new Set(manifest.cells.map(c => c.id));
    for (const [id, cell] of this.cells) if (!wanted.has(id)) {
      this.scene.primitives.remove(cell.tileset);
      this.cells.delete(id);
    }
    const changed = manifest.cells.filter(c => this.cells.get(c.id)?.uri !== c.uri);
    await Promise.all(changed.map(async c => {
      const tileset = await Cesium3DTileset.fromUrl(`/tiles/${c.uri}`, {
        maximumScreenSpaceError: this.detail, enableCollision: true,
        cacheBytes: (PHONE ? 64 : 384) * 1024 * 1024, maximumCacheOverflowBytes: (PHONE ? 64 : 512) * 1024 * 1024,
      });
      tileset.customShader = this.shader;
      const old = this.cells.get(c.id);
      this.scene.primitives.add(tileset);
      this.cells.set(c.id, {uri: c.uri, tileset});
      if (!old) return;
      // keep showing the old version until the new one is ready
      let done = false;
      const swap = () => {
        if (!done) this.scene.primitives.remove(old.tileset);
        done = true;
      };
      tileset.initialTilesLoaded.addEventListener(swap);
      setTimeout(swap, 10_000);
    }));
    return manifest;
  }
}
