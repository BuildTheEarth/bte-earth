import {EllipsoidSurfaceAppearance, GeometryInstance, Material, Primitive, Rectangle, RectangleGeometry, type Viewer} from 'cesium';
import {seconds} from './controls';
import type {Layer} from './layers';

const HEIGHT = 40_000, GONE = 3_000_000, FULL = 9_000_000;

const SHADER = `
float cloudAt(vec2 st) {
  return texture(picture, vec2(fract(st.s + drift), st.t)).r;
}
czm_material czm_getMaterial(czm_materialInput materialInput) {
  czm_material material = czm_getDefaultMaterial(materialInput);
  float cloud = cloudAt(materialInput.st), shadow = cloudAt(materialInput.st + vec2(0.0015, 0.003));
  // a cloud, or the shadow of the one next to it
  float a = cloud * 0.92, b = shadow * 0.28 * (1.0 - a);
  material.diffuse = vec3(1.0) * a / max(a + b, 0.001) + vec3(0.03, 0.06, 0.16) * b / max(a + b, 0.001);
  material.alpha = (a + b) * strength;
  return material;
}`;

/** Clouds that drift around the planet, only seen from far away. */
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
