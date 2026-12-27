import {EllipsoidSurfaceAppearance, GeometryInstance, Material, Primitive, Rectangle, RectangleGeometry, type Viewer} from 'cesium';
import {seconds} from './controls';
import type {Layer} from './layers';

const HEIGHT = 40_000, GONE = 3_000_000, FULL = 9_000_000;

/** Every row of blocks has as many as fit around the planet there, so that they are square everywhere. */
const SHADER = `
const float ROWS = 400.0;
float cloudAt(vec2 st) {
  float row = (floor(st.t * ROWS) + 0.5) / ROWS, count = max(8.0, floor(2.0 * ROWS * sin(row * czm_pi)));
  return smoothstep(0.25, 0.75, texture(picture, vec2(fract((floor(fract(st.s + drift) * count) + 0.5) / count), row)).r);
}
czm_material czm_getMaterial(czm_materialInput materialInput) {
  czm_material material = czm_getDefaultMaterial(materialInput);
  float cloud = cloudAt(materialInput.st), shadow = cloudAt(materialInput.st + vec2(0.003, 0.005));
  // a cloud, or the shadow of the one next to it
  float a = cloud * 0.9, b = shadow * 0.28 * (1.0 - a);
  material.diffuse = vec3(1.0) * a / max(a + b, 0.001) + vec3(0.03, 0.06, 0.16) * b / max(a + b, 0.001);
  material.alpha = (a + b) * strength;
  return material;
}`;

/** Blocky clouds that drift around the planet, only seen from far away. */
export class CloudsLayer implements Layer {
  readonly definition = {id: 'clouds', name: 'Clouds', icon: 'clouds', hint: 'Seen from space', defaultOn: true} as const;
  private clouds?: Primitive;
  private material?: Material;

  constructor(private readonly viewer: Viewer, public enabled: boolean) {
    viewer.scene.preRender.addEventListener(() => this.draw());
  }

  update() {}

  /** From 0 to 1. */
  get strength(): number {
    const far = Math.max(0, Math.min(1, (this.viewer.camera.positionCartographic.height - GONE) / (FULL - GONE)));
    return this.enabled ? far * far * (3 - 2 * far) : 0;
  }

  private draw() {
    const {strength} = this;
    if (strength && !this.clouds) this.make();
    if (!this.clouds || !this.material) return;
    this.clouds.show = strength > 0;
    this.material.uniforms.strength = strength;
    this.material.uniforms.drift = seconds(1) ? -performance.now() / 2_400_000 % 1 : 0; // once around in 40 minutes
  }

  private make() {
    this.material = new Material({translucent: true, fabric: {uniforms: {picture: '/clouds.png', drift: 0, strength: 0}, source: SHADER}});
    this.clouds = this.viewer.scene.primitives.add(new Primitive({
      geometryInstances: new GeometryInstance({geometry: new RectangleGeometry({rectangle: Rectangle.MAX_VALUE, height: HEIGHT, granularity: Math.PI / 90, vertexFormat: EllipsoidSurfaceAppearance.VERTEX_FORMAT})}),
      appearance: new EllipsoidSurfaceAppearance({material: this.material, flat: true, translucent: true}),
      asynchronous: false,
    }), 0);
  }
}
