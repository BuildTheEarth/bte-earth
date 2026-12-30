import {Cartesian3, Cartographic, Math as CesiumMath, type Viewer} from 'cesium';
import type {MinecraftWorld} from './world';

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

/** Metres that the camera stays above what is solid, and how high it climbs by itself: a step or a slope, but not a wall. */
const ABOVE = 1.2, STEP = 2.5, HIGHEST_BUILD = 9500;

/** Keeps the camera out of the ground, walls and water. It can still go below bridges and into rooms. */
export function keepOutOfGround({scene, camera}: Viewer, world: MinecraftWorld) {
  /** Height that the camera needs at a place, or undefined if it is free there. */
  const needed = (at: Cartesian3): number | undefined => {
    const place = Cartographic.fromCartesian(at), {height} = place;
    if (height > HIGHEST_BUILD) return undefined;
    let end = world.solidAt(place);
    if (end === undefined) {
      const ground = scene.globe.getHeight(place);
      return ground !== undefined && height < ground + ABOVE ? ground + ABOVE : undefined;
    }
    place.height = height - ABOVE;
    end = Math.max(end ?? -Infinity, world.solidAt(place) ?? -Infinity);
    return end > -Infinity && end + ABOVE > height ? end + ABOVE : undefined;
  };
  let free: Cartesian3 | undefined, before = performance.now(), checked = 0;
  scene.preUpdate.addEventListener(() => {
    const now = performance.now(), part = 1 - Math.exp((before - now) / 60), at = Cartesian3.clone(camera.positionWC);
    before = now;
    // flights go their own way, and end above the ground
    if ((camera as unknown as {_currentFlight?: object})._currentFlight) return void (free = undefined);
    if (free && Cartesian3.equals(free, at) && now - checked < 400) return; // the blocks can change while the camera stands still
    checked = now;
    const height = needed(at);
    if (height === undefined) return void (free = at);
    const place = Cartographic.fromCartesian(at), rise = height - place.height, moved = free ? Cartesian3.distance(free, at) : Infinity;
    if (free && moved > 0 && moved < 1000 && rise > STEP) {
      const across = Math.sqrt(Math.max(0, moved ** 2 - (Cartographic.fromCartesian(free).height - place.height) ** 2));
      if (rise > across * 1.5) {
        // ran into something: go as far as there was room
        let last = free, next = at;
        for (let i = 0; i < 7; i++) {
          const middle = Cartesian3.midpoint(last, next, new Cartesian3());
          if (needed(middle) === undefined) last = middle;
          else next = middle;
        }
        camera.position = Cartesian3.clone(last);
        free = last;
        return;
      }
    }
    camera.position = Cartesian3.fromRadians(place.longitude, place.latitude, place.height + (rise < 0.05 ? rise + 0.001 : rise * part));
  });
}
