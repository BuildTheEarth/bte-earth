import {Cartesian2, Cartesian3, Cartographic, Color, Credit, Math as CesiumMath, ScreenSpaceEventHandler, ScreenSpaceEventType, Viewer} from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import './style.css';
import {LayerController, LAYERS, type Layer} from './layers';
import {PlaceCard} from './place';
import {PlayersLayer} from './players';
import {setUpSearch} from './search';
import {Ground, groundHeight} from './terrain';
import {MinecraftWorld} from './world';

const PLACES = [
  {name: 'Brussels centre', view: [4.3525, 50.8435, 330, 0, -32]},
  {name: 'Uccle', view: [4.3375, 50.7865, 320, 0, -35]},
  {name: 'Sonian Forest', view: [4.4195, 50.7722, 330, 0, -32]},
  {name: 'Coastal polder', view: [2.93, 51.1665, 260, 0, -32]},
];
const REFRESH_SECONDS = 15, GROUND_REFRESH_MINUTES = 5;

const viewer = new Viewer('globe', {
  baseLayer: false,
  animation: false, timeline: false, baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false,
  navigationHelpButton: false, fullscreenButton: false, infoBox: false, selectionIndicator: false,
  creditContainer: 'credits', msaaSamples: 4,
});
const {scene, camera} = viewer;
scene.globe.baseColor = Color.fromCssColorString('#2f4f9e'); // while the first pictures load
scene.globe.depthTestAgainstTerrain = true;
scene.globe.showGroundAtmosphere = true;
scene.screenSpaceCameraController.minimumZoomDistance = 3;

// --- view state in the URL: #lon,lat,height,heading,pitch/layer+layer/lat,lon of the selected place ---
const [viewPart, layerPart, placePart] = location.hash.slice(1).split('/');
const saved = viewPart.split(',').map(Number);
const activeLayers = layerPart === undefined ? undefined : new Set(layerPart.split('+'));

function goTo(v: number[], seconds: number) {
  const options = {
    destination: Cartesian3.fromDegrees(v[0], v[1], v[2]),
    orientation: {heading: CesiumMath.toRadians(v[3]), pitch: CesiumMath.toRadians(v[4]), roll: 0},
  };
  if (seconds > 0) camera.flyTo({...options, duration: seconds});
  else camera.setView(options);
}

const layers: Layer[] = LAYERS.map(d => new LayerController(viewer, d, activeLayers?.has(d.id) ?? d.defaultOn));
const players = new PlayersLayer(viewer, activeLayers?.has('players') ?? true);
layers.push(players);
const card = new PlaceCard(scene, saveView);

function saveView() {
  const p = camera.positionCartographic;
  const view = [CesiumMath.toDegrees(p.longitude).toFixed(6), CesiumMath.toDegrees(p.latitude).toFixed(6), p.height.toFixed(0),
    CesiumMath.toDegrees(camera.heading).toFixed(0), CesiumMath.toDegrees(camera.pitch).toFixed(0)];
  history.replaceState(null, '', `#${view.join(',')}/${layers.filter(l => l.enabled).map(l => l.definition.id).join('+')}${card.place ? `/${card.place.lat.toFixed(6)},${card.place.lon.toFixed(6)}` : ''}`);
}

goTo(saved.length === 5 && saved.every(Number.isFinite) ? saved : PLACES[0].view, 0);

// a link pasted into the address bar of an open map
addEventListener('hashchange', () => location.reload());

// --- search and places ---
viewer.creditDisplay.addStaticCredit(new Credit('Towns: GeoNames', true));
let flight = 0;
/** Flies to where a place of this many metres across fills the view, above the ground there. */
async function flyAbove(lon: number, lat: number, size: number) {
  const mine = ++flight, away = Math.max(200, size * 1.2), pitch = -40;
  const timeout = new Promise<number>(resolve => setTimeout(resolve, 5000, 0));
  const height = await Promise.race([groundHeight(lon, lat).catch(() => 0), timeout]);
  if (mine !== flight) return; // another place was chosen meanwhile
  goTo([lon, lat - away * Math.cos(CesiumMath.toRadians(pitch)) / 111_320, height + away * -Math.sin(CesiumMath.toRadians(pitch)), 0, pitch], 2.5);
}
setUpSearch(result => {
  card.show(result);
  flyAbove(result.lon, result.lat, result.size);
});
new ScreenSpaceEventHandler(scene.canvas).setInputAction((click: {position: Cartesian2}) => {
  if (players.visit(scene.pick(click.position)?.id)) return;
  const hit = scene.pickPosition(click.position) ?? camera.pickEllipsoid(click.position);
  if (!hit) return card.close();
  const at = Cartographic.fromCartesian(hit);
  card.show({lon: CesiumMath.toDegrees(at.longitude), lat: CesiumMath.toDegrees(at.latitude), height: at.height});
}, ScreenSpaceEventType.LEFT_CLICK);
const [placeLat, placeLon] = (placePart ?? '').split(',').map(Number);
if (Math.abs(placeLat) <= 90 && Math.abs(placeLon) <= 180) card.show({lon: placeLon, lat: placeLat});

// --- panel ---
for (const place of PLACES) {
  const button = document.createElement('button');
  button.textContent = place.name;
  button.onclick = () => {
    flight++;
    goTo(place.view, 2.5);
  };
  document.querySelector('#places')!.append(button);
}
const addLayer = (name: string, checked: boolean, onChange?: (on: boolean) => void) => {
  const label = document.createElement('label'), box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = checked;
  box.disabled = !onChange;
  label.classList.toggle('locked', !onChange);
  box.onchange = () => onChange?.(box.checked);
  const count = document.createElement('span');
  label.append(box, name, count);
  document.querySelector('#layers')!.append(label);
  return count;
};
addLayer('Minecraft world', true);
for (const layer of layers) {
  const count = addLayer(layer.definition.name, layer.enabled, on => {
    layer.enabled = on;
    layer.update();
    saveView();
  });
  if (layer === players) players.onCount = n => count.textContent = n === undefined ? '' : `${n} online`;
}

camera.moveEnd.addEventListener(() => {
  saveView();
  layers.forEach(l => l.update());
});
layers.forEach(l => l.update());

// --- world ---
const world = new MinecraftWorld(scene), ground = new Ground(viewer);
let groundTime = 0;
const status = document.querySelector<HTMLOutputElement>('#status')!;
let failed = false;
async function refresh() {
  try {
    const manifest = await world.refresh();
    // redrawing the planet is heavier than swapping a changed cell, and only matters from far away
    if (Date.now() - groundTime > GROUND_REFRESH_MINUTES * 60_000) {
      await ground.update(manifest);
      groundTime = Date.now();
    }
    failed = false;
  } catch (error) {
    console.error(error);
    failed = true;
  }
}
await refresh();
setInterval(refresh, REFRESH_SECONDS * 1000);

let frames = 0;
scene.postRender.addEventListener(() => frames++);
setInterval(() => {
  const loading = [...world.cells.values()].some(c => c.tileset.show && !c.tileset.tilesLoaded);
  status.textContent = failed ? 'World tiles unavailable, retrying' : `${loading ? 'Loading, ' : ''}${frames} fps`;
  frames = 0;
}, 1000);

if (import.meta.env.DEV) Object.assign(window, {bteEarth: {viewer, world, layers, players, card, goTo}});
