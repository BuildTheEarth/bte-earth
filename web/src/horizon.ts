import {Cartesian3, Ellipsoid} from 'cesium';

/** Whether the line between two points passes through the planet, taken slightly smaller so that valleys count as open. */
export function behindPlanet(camera: Cartesian3, point: Cartesian3): boolean {
  const scale = new Cartesian3(...(['x', 'y', 'z'] as const).map(k => 1 / (Ellipsoid.WGS84.radii[k] - 1000)));
  const a = Cartesian3.multiplyComponents(camera, scale, new Cartesian3()), b = Cartesian3.multiplyComponents(point, scale, new Cartesian3());
  const d = Cartesian3.subtract(b, a, new Cartesian3());
  const t = -Cartesian3.dot(a, d) / Cartesian3.dot(d, d);
  if (!(t > 0 && t < 1)) return false;
  return Cartesian3.magnitudeSquared(Cartesian3.add(a, Cartesian3.multiplyByScalar(d, t, d), d)) < 1;
}
