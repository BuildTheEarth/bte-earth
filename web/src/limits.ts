import {Cartesian3, Math as CesiumMath, type Viewer} from 'cesium';

const RADIUS = 6_371_000, NEARLY_POLE = 84, SHOWN = 20;

/** Northernmost and southernmost degree for a camera at this height: the poles stay near the edge of the planet or behind it. */
export function furthestNorth(height: number): number {
  const horizon = CesiumMath.toDegrees(Math.acos(RADIUS / (RADIUS + Math.max(0, height))));
  return Math.min(NEARLY_POLE, 90 - horizon + SHOWN);
}

/** Keeps the planet upright, with the poles out of sight and no smaller than makes sense. It gives a little and then springs back. */
export function limitView({scene, camera}: Viewer, highest: number) {
  scene.screenSpaceCameraController.maximumZoomDistance = highest;
  let before = performance.now();
  scene.preUpdate.addEventListener(() => {
    const now = performance.now(), part = 1 - Math.exp((before - now) / 90);
    before = now;
    const {longitude, latitude, height} = camera.positionCartographic, limit = CesiumMath.toRadians(furthestNorth(height));
    const over = Math.abs(latitude) - limit, high = height - highest;
    if (over <= 0 && high <= 0) return;
    const {heading, pitch, roll} = camera;
    camera.setView({
      destination: Cartesian3.fromRadians(longitude, latitude - Math.sign(latitude) * (over < 1e-4 ? Math.max(0, over) : over * part), height - (high < 100 ? Math.max(0, high) : high * part)),
      orientation: {heading, pitch, roll},
    });
  });
}
