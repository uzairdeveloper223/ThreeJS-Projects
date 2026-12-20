// Alpine Vale entry point: renderer, terrain mesh, GPU water simulation loop,
// floating-body physics, stone dropping, UI and the frame loop.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createSky } from './sky.js';
import { createScenery } from './scenery.js';
import { createWaterSim, SIM_SIZE } from './watersim.js';
import { createWater } from './water.js';
import { createWaterfall } from './waterfall.js';
import { createGodRays } from './godrays.js';
import { createParticles } from './particles.js';
import { createAudio } from './audio.js';
import { makeGroundTexture } from './textures.js';
import { createRiver } from './hydrology.js';
import {
  TERRAIN_SIZE, LAKE, LAKE_LEVEL, FALLS, WATER_RECT, SNOW_LINE, OUTFLOW,
  terrainHeight, terrainNormal, inWaterRect, upperStreamX, outflowStreamX, outflowBed,
} from './terrain.js';
import { clamp, lerp, smoothstep, fbm2, noise2 } from './util.js';

const $ = (sel) => document.querySelector(sel);

// ---------------------------------------------------------------------------
// URL parameters
// ---------------------------------------------------------------------------
const query = new URLSearchParams(window.location.search);
const params = {
  quality: ['low', 'medium', 'high', 'auto'].includes(query.get('quality')) ? query.get('quality') : 'auto',
  time: query.has('time') ? clamp(parseFloat(query.get('time')) || 0.2, 0, 1) : 0.2,
};

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------
const canvas = $('#scene');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
} catch (err) {
  const loading = $('#loading');
  if (loading) loading.innerHTML = '<div class="loader"><span>WebGL is not available in this browser.</span></div>';
  throw err;
}
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.15, 1400);
camera.position.set(17, 10.6, 42);

const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 5.0, -13);
controls.enableDamping = true;
controls.dampingFactor = 0.065;
controls.enablePan = false;
controls.minDistance = 14;
controls.maxDistance = 96;
controls.minPolarAngle = 0.3;
controls.maxPolarAngle = 1.5;
controls.minAzimuthAngle = -1.12;
controls.maxAzimuthAngle = 1.12;
controls.rotateSpeed = 0.5;
controls.zoomSpeed = 0.75;
controls.update();

// ---------------------------------------------------------------------------
// Terrain
// ---------------------------------------------------------------------------
function buildTerrain() {
  const seg = 220;
  const geo = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, seg, seg);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  // Non-uniform grid: cells are ~3x finer around the tarn and the cliff face
  // (about 0.5 m) and coarser out on the distant mountain ring.
  const WARP = 1.45;
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getX(i) / (TERRAIN_SIZE / 2);
    const v = pos.getZ(i) / (TERRAIN_SIZE / 2);
    const x = Math.sign(u) * Math.pow(Math.abs(u), WARP) * (TERRAIN_SIZE / 2);
    const z = Math.sign(v) * Math.pow(Math.abs(v), WARP) * (TERRAIN_SIZE / 2);
    pos.setXYZ(i, x, terrainHeight(x, z), z);
  }
  geo.computeVertexNormals();
  const nrm = geo.attributes.normal;

  // Vertex colours are multipliers over the neutral detail texture.
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  const cTmp = new THREE.Color();
  const cMeadow = new THREE.Color(0.42, 0.6, 0.26);
  const cDry = new THREE.Color(0.64, 0.58, 0.33);
  const cHeather = new THREE.Color(0.32, 0.34, 0.22);
  const cForestFloor = new THREE.Color(0.27, 0.32, 0.19);
  const cRock = new THREE.Color(0.52, 0.54, 0.6);
  const cRockDark = new THREE.Color(0.23, 0.25, 0.31);
  const cSnow = new THREE.Color(2.15, 2.2, 2.32);
  const cShore = new THREE.Color(1.05, 1.02, 0.9);
  const cBed = new THREE.Color(0.42, 0.5, 0.42);
  const cBedDeep = new THREE.Color(0.12, 0.22, 0.22);

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const h = pos.getY(i);
    const ny = nrm.getY(i);
    const n1 = fbm2(x * 0.045 + 3.3, z * 0.045 - 6.1, 3);
    const n2 = noise2(x * 0.23 + 1.2, z * 0.23 - 4.4);

    if (h < 0.2) {
      // Lake bed: pale gravel at the shore sinking to dark glacial silt.
      c.copy(cShore).lerp(cBed, smoothstep(0.05, -1.2, h)).lerp(cBedDeep, smoothstep(-1.2, -7.0, h));
    } else {
      c.copy(cMeadow).lerp(cDry, smoothstep(0.36, 0.7, n1) * 0.72);
      c.lerp(cHeather, smoothstep(0.55, 0.8, fbm2(x * 0.09 - 1.1, z * 0.09 + 5.2, 2)) * 0.42);
      c.lerp(cForestFloor, smoothstep(7, 19, h) * (1 - smoothstep(22, 31, h)) * 0.42);
      // Exposed rock on steep faces, plus outcrops higher up the valley walls.
      const steep = 1 - smoothstep(0.56, 0.84, ny);
      const outcrop = smoothstep(0.62, 0.82, fbm2(x * 0.06 + 8.7, z * 0.06 - 3.9, 3)) * smoothstep(9, 26, h) * 0.8;
      const rockMix = clamp(steep * 1.15 + outcrop * (1 - steep * 0.5), 0, 1);
      // Bedded strata: tilted bands of light and dark rock, broken up into
      // broad patches so cliff faces read as layered stone rather than streaks.
      const patch = fbm2(x * 0.085 + 2.0, z * 0.085 - 7.3, 3);
      const band = Math.sin(h * 1.75 + x * 0.07 + z * 0.05 + n2 * 2.4 + patch * 3.0);
      const strata = 0.68 + 0.19 * band + 0.3 * patch + 0.1 * n2;
      cTmp.copy(cRock).lerp(cRockDark, smoothstep(0.36, 0.68, patch) * 0.85).multiplyScalar(strata);
      c.lerp(cTmp, rockMix);
      // Snow: altitude + wobble, only where it can settle (not on cliffs),
      // with a little caught on ledge bands across the rock faces.
      const wob = (n1 - 0.5) * 16;
      const alt = smoothstep(SNOW_LINE - 5, SNOW_LINE + 12, h + wob);
      const flat = smoothstep(0.42, 0.76, ny);
      const snow = clamp(alt * flat + alt * rockMix * (0.18 + 0.42 * smoothstep(0.15, 0.75, band)), 0, 1);
      c.lerp(cSnow, snow);
    }
    const v = 0.9 + 0.2 * n2;
    colors[i * 3] = c.r * v;
    colors[i * 3 + 1] = c.g * v;
    colors[i * 3 + 2] = c.b * v;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const texture = makeGroundTexture(renderer);
  texture.repeat.set(44, 44);

  const material = new THREE.MeshLambertMaterial({ map: texture, vertexColors: true });
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  mesh.name = 'terrain';
  scene.add(mesh);
  return { mesh, material, texture };
}

const terrain = buildTerrain();
const sky = createSky(scene, renderer);
const sim = createWaterSim(renderer, 'medium');

// ---------------------------------------------------------------------------
// Hydrology: one discharge threads the whole valley — mountain brook → plateau
// stream → spillway lip → waterfall → plunge pool → tarn → lip notch → outflow
// river. Both rivers are 1D Saint-Venant chains whose cross-sections are
// measured from the terrain: the upper one starts high on the north slope,
// tumbles down the gully, slows on the plateau and pours over the sill.
// ---------------------------------------------------------------------------
const upperRiver = createRiver({
  zStart: -77, zEnd: FALLS.lipZ - 0.05, nodes: 64, cx: upperStreamX,
  bedAt: (x, z) => terrainHeight(x, z), manning: 0.05, warm: 60, label: 'upper stream',
});
const outflowRiver = createRiver({
  zStart: OUTFLOW.mouthZ - 0.9, zEnd: OUTFLOW.endZ, nodes: 86, cx: outflowStreamX,
  bedAt: outflowBed, manning: 0.05, warm: 110, label: 'outflow river',
});

// Spin both rivers up to steady flow right away so the waterfall is built at
// the real stream surface height and the first visible frame is already flowing.
upperRiver.setInflow(0.55);
outflowRiver.setInflow(0.55);
upperRiver.advance(0);
outflowRiver.advance(0);

const water = createWater(scene, renderer, sim);
const waterfall = createWaterfall(scene, { upper: upperRiver, outflow: outflowRiver });
const particles = createParticles(scene, waterfall);
const scenery = createScenery(scene, 'medium');
const post = createGodRays(renderer);
const audio = createAudio();

// The waterfall drives the plunge pool in the simulation.
sim.setFalls(FALLS.x, -27.2, 3.4, 3.2);
sim.setFallsDir(0, 1);

// Outlet control: a broad-crested weir over the rock lip. The head is the
// simulated lake surface at the mouth, so waves from the falls or a dropped
// stone briefly change the discharge, which the river then routes downstream.
const OUTLET = {
  crest: OUTFLOW.crest,
  width: 2.6, // notch width (m)
  cw: 0.55, // broad-crested weir coefficient
  radius: 3.0, // drain zone in the simulation (m)
  q: 0.55, // smoothed discharge (m³/s)
  x: outflowStreamX(OUTFLOW.mouthZ + 0.5),
  z: OUTFLOW.mouthZ + 0.5,
  probes: [-0.8, 0, 0.8].map((o) => ({ x: outflowStreamX(OUTFLOW.mouthZ + 0.5) + o, z: OUTFLOW.mouthZ + 0.5 })),
};
outflowRiver.setInflow(OUTLET.q);
upperRiver.setInflow(OUTLET.q);
sim.setOutlet(OUTLET.x, OUTLET.z, OUTLET.radius, 0.14);
let outletClock = 0;

function updateHydrology(dt) {
  outletClock += dt;
  if (outletClock >= 0.1) {
    // Sample the lake surface over the notch and apply the weir equation.
    const hs = sim.sampleHeights(OUTLET.probes);
    let mean = 0;
    for (let i = 0; i < hs.length; i++) mean += hs[i];
    mean /= hs.length;
    const head = Math.max(0, LAKE_LEVEL + mean - OUTLET.crest);
    let q = head > 0.02 ? OUTLET.cw * OUTLET.width * Math.sqrt(9.81) * Math.pow((2 / 3) * head, 1.5) : 0;
    q = clamp(q, 0.05, 1.5);
    OUTLET.q += (q - OUTLET.q) * clamp(outletClock / 1.4, 0, 1);
    outletClock = 0;
    outflowRiver.setInflow(OUTLET.q);
    upperRiver.setInflow(OUTLET.q);
    // Drain rate matched to the discharge leaving the lip (1/s).
    const area = Math.PI * OUTLET.radius * OUTLET.radius * 0.32;
    sim.setOutlet(OUTLET.x, OUTLET.z, OUTLET.radius, clamp(OUTLET.q / area, 0.02, 0.6));
  }
  outflowRiver.advance(dt);
  upperRiver.advance(dt);
}

// ---------------------------------------------------------------------------
// Wind: wandering direction, layered turbulence and travelling gust fronts
// ---------------------------------------------------------------------------
const windState = { dirX: 0.78, dirZ: -0.62, wind: 0.3, time: 0, baseAngle: -0.6, fronts: [] };

function updateWind(dt) {
  windState.time += dt;
  const t = windState.time;
  const angle = windState.baseAngle + Math.sin(t * 0.043) * 0.3 + Math.sin(t * 0.107 + 1.7) * 0.14;
  let w = 0.3 + 0.1 * Math.sin(t * 0.21) + 0.06 * Math.sin(t * 0.63 + 1.1) + 0.035 * Math.sin(t * 1.7 + 0.3);
  for (let i = windState.fronts.length - 1; i >= 0; i--) {
    const f = windState.fronts[i];
    const age = t - f.start;
    if (age > f.dur) {
      windState.fronts.splice(i, 1);
      continue;
    }
    const p = age / f.dur;
    // Fast rise, slow fall: a gust arrives quickly and eases out.
    const env = p < 0.22 ? Math.pow(p / 0.22, 0.8) : Math.pow(1 - (p - 0.22) / 0.78, 1.6);
    w += f.strength * env;
  }
  windState.wind = clamp(w, 0.04, 1.35);
  windState.dirX = Math.cos(angle);
  windState.dirZ = Math.sin(angle);
}

function windName(w) {
  if (w < 0.22) return 'Still air';
  if (w < 0.4) return 'Light breeze';
  if (w < 0.62) return 'Fresh breeze';
  if (w < 0.86) return 'Strong wind';
  return 'Mountain gale';
}

function triggerGust(strength = 1) {
  windState.fronts.push({ start: windState.time, dur: 3.6 + Math.random() * 1.8, strength: 0.52 * strength });
  if (windState.fronts.length > 4) windState.fronts.shift();
  ensureAudio();
  audio.gust(clamp(strength, 0.4, 1.2), Math.random() < 0.5 ? -1 : 1);
}

// ---------------------------------------------------------------------------
// UI references
// ---------------------------------------------------------------------------
const ui = {
  fps: $('#fps'),
  calls: $('#calls'),
  tris: $('#tris'),
  sound: $('#sound'),
  soundLabel: $('#sound-label'),
  panel: $('#panel'),
  panelToggle: $('#panel-toggle'),
  time: $('#time'),
  timeLabel: $('#time-label'),
  simLabel: $('#sim-label'),
  windLabel: $('#wind-label'),
  gust: $('#gust'),
  stone: $('#stone'),
  crack: $('#crack'),
  quality: $('#quality'),
  qualityLabel: $('#quality-label'),
  hint: $('#hint'),
  toast: $('#toast'),
  loading: $('#loading'),
};

let toastTimer = 0;
function toast(message, ms = 2400) {
  if (!ui.toast) return;
  ui.toast.textContent = message;
  ui.toast.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => ui.toast.classList.remove('show'), ms);
}

function timeName(t) {
  if (t < 0.07) return 'Dawn';
  if (t < 0.3) return 'Morning';
  if (t < 0.55) return 'Midday';
  if (t < 0.7) return 'Afternoon';
  if (t < 0.85) return 'Golden hour';
  if (t < 0.94) return 'Dusk';
  return 'Night';
}

function updateSoundUI() {
  const on = audio.enabled && audio.started;
  if (ui.soundLabel) ui.soundLabel.textContent = on ? 'on' : 'off';
  if (ui.sound) {
    ui.sound.classList.toggle('on', on);
    ui.sound.setAttribute('aria-pressed', String(on));
  }
}

function ensureAudio() {
  if (!audio.started) {
    audio.start();
    updateSoundUI();
  }
}

// ---------------------------------------------------------------------------
// Quality presets + auto stepping
// ---------------------------------------------------------------------------
const QUALITY_ORDER = ['low', 'medium', 'high'];
const PIXEL_CAPS = { low: 1.0, medium: 1.35, high: 2.0 };
let currentLevel = 'medium';
let autoLevel = 'medium';
let auto = params.quality === 'auto';
let qualityCooldown = 4;

function applyPixelRatio() {
  const cap = PIXEL_CAPS[currentLevel] || 1.25;
  const pr = Math.min(window.devicePixelRatio || 1, cap);
  renderer.setPixelRatio(pr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  post.setSize(window.innerWidth * pr, window.innerHeight * pr);
}

function updateQualityUI() {
  if (ui.qualityLabel) ui.qualityLabel.textContent = auto ? `Auto · ${currentLevel}` : currentLevel;
  if (ui.simLabel) ui.simLabel.textContent = `${SIM_SIZE[currentLevel]}² grid`;
  if (ui.quality) {
    for (const btn of ui.quality.querySelectorAll('button')) {
      const on = btn.dataset.quality === params.quality;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    }
  }
}

function applyLevel(level, force = false) {
  if (!force && level === currentLevel) return;
  currentLevel = level;
  scenery.setQuality(level);
  sim.setLevel(level);
  sky.setQuality(level);
  post.setQuality(level);
  applyPixelRatio();
  updateQualityUI();
}

function setQuality(name) {
  params.quality = name;
  auto = name === 'auto';
  qualityCooldown = 4;
  applyLevel(auto ? autoLevel : name);
  updateQualityUI();
}

function setTime(t) {
  params.time = clamp(t, 0, 1);
  if (ui.time) ui.time.value = String(params.time);
  if (ui.timeLabel) ui.timeLabel.textContent = timeName(params.time);
}

// ---------------------------------------------------------------------------
// Dropping stones and cracking ice
// ---------------------------------------------------------------------------
const stoneGeo = new THREE.IcosahedronGeometry(0.17, 0);
const stoneMat = new THREE.MeshLambertMaterial({ color: 0x7d838a, flatShading: true });
const stones = Array.from({ length: 6 }, () => {
  const mesh = new THREE.Mesh(stoneGeo, stoneMat);
  mesh.visible = false;
  mesh.castShadow = true;
  scene.add(mesh);
  return { mesh, active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, rx: 0, rz: 0, power: 1 };
});

function panFor(x) {
  return clamp((x - camera.position.x) / 30, -0.8, 0.8) * 0.35;
}

/** Launch a stone that will fall onto the lake at (x, z); impact adds a splash impulse. */
function dropStone(x, z, power = 1, silent = false) {
  if (!inWaterRect(x, z, 3)) return false;
  if (terrainHeight(x, z) > -0.16) {
    if (!silent) toast('Too shallow there — aim for deeper water.');
    return false;
  }
  const s = stones.find((st) => !st.active) || stones[0];
  s.active = true;
  s.x = x;
  s.z = z;
  s.y = 7.5 + Math.random() * 4.5;
  s.vx = (Math.random() - 0.5) * 0.5;
  s.vz = (Math.random() - 0.5) * 0.5;
  s.vy = -1.4;
  s.rx = Math.random() * 6;
  s.rz = Math.random() * 6;
  s.power = power;
  s.mesh.visible = true;
  s.mesh.position.set(x, s.y, z);
  s.mesh.scale.setScalar(0.75 + Math.random() * 0.6);
  ensureAudio();
  return true;
}

/** Called when a falling stone touches the water surface. */
function stoneImpact(s) {
  s.active = false;
  s.mesh.visible = false;
  const p = s.power;
  const depth = clamp(-terrainHeight(s.x, s.z) / 6.5, 0.2, 1); // deeper water → bigger cavity, bigger wave
  // 1. Velocity impulse in the shallow-water sim: the stone's momentum hitting the surface.
  sim.addSplash(s.x, s.z, 0.8 * p * (0.55 + 0.55 * depth), 0.022 + Math.random() * 0.008, 1.1);
  // 2. Floater dynamics: radial horizontal shove + upward kick.
  water.impulseAt(s.x, s.z, 0.8 * p);
  // 3. Droplet burst and synthesised splash.
  particles.splash(s.x, 0.06, s.z, 22 + Math.round(10 * p), p * (0.7 + 0.45 * depth));
  audio.splash(p * (0.65 + 0.45 * depth), panFor(s.x));
}

/** Random point on the open lake that is currently in view. */
function visibleLakePoint() {
  const v = new THREE.Vector3();
  for (let i = 0; i < 60; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.random()) * 0.82;
    const x = LAKE.x + Math.cos(a) * LAKE.rx * r;
    const z = LAKE.z + Math.sin(a) * LAKE.rz * r;
    if (terrainHeight(x, z) > -1.3) continue;
    // Avoid landing right on a floater.
    let onFloater = false;
    for (const f of water.floaters) if (Math.hypot(f.x - x, f.z - z) < 1.6) onFloater = true;
    if (onFloater) continue;
    v.set(x, LAKE_LEVEL, z).project(camera);
    if (Math.abs(v.x) < 0.72 && Math.abs(v.y) < 0.62 && v.z < 1) return { x, z };
  }
  return { x: LAKE.x + (Math.random() - 0.5) * 12, z: LAKE.z + (Math.random() - 0.5) * 10 };
}

function dropStoneSomewhere() {
  const pt = visibleLakePoint();
  dropStone(pt.x, pt.z, 0.95 + Math.random() * 0.25, true);
}

/** A hairline crack snaps across the ice: shoves the floes, ripples the water, rings out. */
function crackIce(silent = false) {
  // Ambient cracks stay silent until the visitor has switched sound on.
  if (!silent) ensureAudio();
  let best = null;
  for (const f of water.floaters) {
    if (f.kind !== 'ice') continue;
    const proj = new THREE.Vector3(f.x, 0, f.z).project(camera);
    const inView = Math.abs(proj.x) < 0.9 && Math.abs(proj.y) < 0.85 && proj.z < 1;
    if (!best || inView) best = f;
    if (inView) break;
  }
  if (!best) best = water.floaters[0];
  // The crack radiates a few metres: several small impulses around the floe.
  const ang = Math.random() * Math.PI * 2;
  for (let i = 0; i < 3; i++) {
    const ox = Math.cos(ang + i * 2.1) * (1.4 + i * 0.9);
    const oz = Math.sin(ang + i * 2.1) * (1.4 + i * 0.9);
    const x = clamp(best.x + ox, WATER_RECT.x0 + 3, WATER_RECT.x1 - 3);
    const z = clamp(best.z + oz, WATER_RECT.z0 + 3, WATER_RECT.z1 - 3);
    if (terrainHeight(x, z) < -0.3) sim.addSplash(x, z, 0.26 - i * 0.055, 0.028, 0.8);
  }
  water.impulseAt(best.x, best.z, 0.55);
  particles.splash(best.x, 0.1, best.z, 12, 0.6);
  audio.crack(panFor(best.x));
  if (!silent) toast('A crack snaps across the ice sheet.');
}

// --- falling stones + ambient ice cracks ---
let nextAmbientCrack = 14;

function updateStones(dt) {
  for (const s of stones) {
    if (!s.active) continue;
    s.vy -= 9.8 * dt;
    s.x += s.vx * dt;
    s.z += s.vz * dt;
    s.y += s.vy * dt;
    s.rx += dt * 5.5;
    s.rz += dt * 4.3;
    s.mesh.position.set(s.x, s.y, s.z);
    s.mesh.rotation.set(s.rx, 0.4, s.rz);
    if (s.y <= LAKE_LEVEL + 0.04) stoneImpact(s);
  }
}

// ---------------------------------------------------------------------------
// Pointer: click the lake to drop a stone (orbit drags are ignored)
// ---------------------------------------------------------------------------
const raycaster = new THREE.Raycaster();
const pointerNdc = new THREE.Vector2();
const waterPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -LAKE_LEVEL);
const planeHit = new THREE.Vector3();
let downX = 0;
let downY = 0;
let downId = -1;

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  downX = e.clientX;
  downY = e.clientY;
  downId = e.pointerId;
});

canvas.addEventListener('pointerup', (e) => {
  if (e.pointerId !== downId) return;
  downId = -1;
  const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
  // An orbit drag has to *move*; a slow press-and-release (e.g. on a device that
  // takes a while to draw a frame) is still a click, so only distance matters.
  if (moved > 6) return;
  pointerNdc.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointerNdc, camera);
  const hit = raycaster.ray.intersectPlane(waterPlane, planeHit);
  if (!hit) return;
  // Only react when the click actually lands on the tarn.
  const e2 = Math.hypot((hit.x - LAKE.x) / LAKE.rx, (hit.z - LAKE.z) / LAKE.rz);
  if (e2 > 1.07 || !inWaterRect(hit.x, hit.z, 2)) return;
  ensureAudio();
  if (!dropStone(hit.x, hit.z, 1.0)) return;
  // Tiny ripple where the stone is about to land (anticipation as it falls).
});

// ---------------------------------------------------------------------------
// UI wiring
// ---------------------------------------------------------------------------
if (ui.time) {
  ui.time.value = String(params.time);
  ui.time.addEventListener('input', () => {
    setTime(parseFloat(ui.time.value));
  });
}
setTime(params.time);

if (ui.gust) {
  ui.gust.addEventListener('click', () => {
    triggerGust(1);
  });
}
if (ui.stone) {
  ui.stone.addEventListener('click', () => {
    ensureAudio();
    dropStoneSomewhere();
  });
}
if (ui.crack) {
  ui.crack.addEventListener('click', () => {
    crackIce();
  });
}
if (ui.sound) {
  ui.sound.addEventListener('click', () => {
    audio.toggle();
    updateSoundUI();
  });
}
if (ui.quality) {
  ui.quality.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-quality]');
    if (!btn) return;
    setQuality(btn.dataset.quality);
  });
}
if (ui.panelToggle && ui.panel) {
  ui.panelToggle.addEventListener('click', () => {
    const collapsed = ui.panel.classList.toggle('collapsed');
    ui.panelToggle.textContent = collapsed ? '+' : '–';
    ui.panelToggle.title = collapsed ? 'Show controls' : 'Collapse controls';
    ui.panelToggle.setAttribute('aria-expanded', String(!collapsed));
  });
}

window.addEventListener('keydown', (e) => {
  const tag = e.target && e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  const key = e.key.toLowerCase();
  if (key === 'd') {
    ensureAudio();
    dropStoneSomewhere();
  } else if (key === 'c') {
    crackIce();
  } else if (key === 'g') {
    triggerGust(1);
  } else if (key === 'm') {
    audio.toggle();
    updateSoundUI();
  } else if (key === '1') setQuality('low');
  else if (key === '2') setQuality('medium');
  else if (key === '3') setQuality('high');
  else if (key === '0' || key === 'a') setQuality('auto');
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  applyPixelRatio();
});

// ---------------------------------------------------------------------------
// Frame loop
// ---------------------------------------------------------------------------
const timer = new THREE.Timer();
timer.connect(document);

let elapsed = 0;
let frames = 0;
let sampleTime = 0;
let lowStreak = 0;
let highStreak = 0;
let framesDrawn = 0;

function autoAdjust(windowSeconds, fps) {
  if (!auto) {
    lowStreak = 0;
    highStreak = 0;
    return;
  }
  qualityCooldown = Math.max(0, qualityCooldown - windowSeconds);
  if (qualityCooldown > 0 || elapsed < 3) return;
  const idx = QUALITY_ORDER.indexOf(currentLevel);
  if (fps < 26 && idx > 0) {
    lowStreak += windowSeconds;
    highStreak = 0;
    if (lowStreak >= 1.6) {
      autoLevel = QUALITY_ORDER[idx - 1];
      lowStreak = 0;
      qualityCooldown = 3;
      applyLevel(autoLevel);
    }
  } else if (fps > 55 && idx < QUALITY_ORDER.length - 1) {
    highStreak += windowSeconds;
    lowStreak = 0;
    if (highStreak >= 5) {
      autoLevel = QUALITY_ORDER[idx + 1];
      highStreak = 0;
      qualityCooldown = 6;
      applyLevel(autoLevel);
    }
  } else {
    lowStreak = 0;
    highStreak = 0;
  }
}

const camGroundNormal = new THREE.Vector3();

function onWake(f) {
  // A drifting floater disturbs the water ahead of it.
  sim.addSplash(f.x, f.z, f.kind === 'log' ? 0.06 : 0.035, 0.04, 0.7);
}

function frame() {
  timer.update();
  const rawDt = timer.getDelta();
  const dt = Math.min(rawDt, 0.05);
  elapsed = timer.getElapsed();

  // --- wind simulation ---
  updateWind(dt);

  // --- camera ---
  controls.update();
  {
    // Keep the camera above the ground and the lake surface.
    const p = camera.position;
    const ground = Math.max(terrainHeight(p.x, p.z), LAKE_LEVEL);
    if (p.y < ground + 1.8) p.y = ground + 1.8;
  }

  // --- sky / light ---
  sky.applyTime(params.time, elapsed);
  sky.follow(camera, dt);
  const st = sky.sky;

  // --- water simulation (fixed-step shallow water) → surface → floaters ---
  sim.setWind(windState.dirX, windState.dirZ, windState.wind);
  sim.setTime(elapsed);
  updateHydrology(dt);
  sim.update(dt);
  waterfall.update(dt, elapsed, st, camera);
  water.update(dt, elapsed, windState, st, camera, onWake);
  updateStones(dt);

  scenery.update(elapsed, windState);

  // --- particles ---
  particles.update(dt, elapsed, windState, st, camera, canvas.height, renderer.getPixelRatio());

  // --- audio follows proximity to the falls / river, wind, night ---
  const dFalls = Math.hypot(camera.position.x - FALLS.x, camera.position.y - 3, camera.position.z + 27);
  const fallsProx = clamp(1.35 - dFalls / 48, 0, 1);
  const dStream = Math.hypot(camera.position.x - 2, camera.position.y, camera.position.z - 25);
  const streamProx = clamp(1.25 - dStream / 44, 0, 1);
  audio.update(windState.wind, st.night, fallsProx, streamProx);

  // --- occasional ice crack at night / dusk, when the lake is on screen ---
  if (elapsed > nextAmbientCrack && st.night > 0.35) {
    nextAmbientCrack = elapsed + 16 + Math.random() * 26;
    crackIce(true);
  } else if (elapsed > nextAmbientCrack) {
    nextAmbientCrack = elapsed + 6;
  }

  // --- render: scene → procedural god rays → composite ---
  post.render(scene, camera, elapsed, st.rays, st.sunDir, st.sunColor, st.night, windState);
  framesDrawn++;

  // --- HUD / fps / auto quality ---
  frames++;
  sampleTime += rawDt;
  if (sampleTime >= 0.5) {
    const fps = frames / sampleTime;
    autoAdjust(sampleTime, fps);
    if (ui.fps) ui.fps.textContent = String(Math.round(fps));
    if (ui.calls) ui.calls.textContent = String(post.stats.calls);
    if (ui.tris) ui.tris.textContent = `${Math.round(post.stats.triangles / 1000)}k`;
    if (ui.windLabel) ui.windLabel.textContent = windName(windState.wind);
    frames = 0;
    sampleTime = 0;
  }

  // --- hide the loading veil after the first frames ---
  if (elapsed > 0.4 && ui.loading && !ui.loading.classList.contains('done')) {
    ui.loading.classList.add('done');
    window.setTimeout(() => ui.loading.remove(), 900);
  }
}

// Apply the starting quality and start rendering.
applyLevel(params.quality === 'auto' ? autoLevel : params.quality, true);
updateSoundUI();
renderer.setAnimationLoop(frame);

// Debug / test handle.
window.alpine = {
  renderer,
  scene,
  camera,
  controls,
  sky,
  sim,
  water,
  waterfall,
  particles,
  scenery,
  post,
  audio,
  wind: windState,
  terrain,
  upperRiver,
  outflowRiver,
  outlet: OUTLET,
  updateHydrology,
  dropStone,
  dropStoneSomewhere,
  crackIce,
  triggerGust,
  setQuality,
  setTime,
  get quality() {
    return currentLevel;
  },
  get elapsed() {
    return elapsed;
  },
  get frames() {
    return framesDrawn;
  },
};
