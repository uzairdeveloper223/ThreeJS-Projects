// Elderwood entry point: renderer, terrain mesh, orbit + first-person walk mode,
// planting, UI and the frame loop.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createSky } from './sky.js';
import { createForest, QUALITY_COUNTS } from './forest.js';
import { createGodRays } from './godrays.js';
import { createParticles } from './particles.js';
import { createAudio } from './audio.js';
import { createWind } from './wind.js';
import { makeGroundTexture } from './textures.js';
import { TERRAIN_SIZE, CLEARING_RADIUS, FOREST_OUTER, terrainHeight } from './terrain.js';
import { clamp, smoothstep, fbm2, noise2 } from './util.js';

const $ = (sel) => document.querySelector(sel);
const damp = THREE.MathUtils.damp;

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

const canvas = $('#scene');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    powerPreference: 'high-performance',
  });
} catch (err) {
  const loading = $('#loading');
  if (loading) loading.innerHTML = '<div class="loader"><span>WebGL is not available in this browser.</span></div>';
  throw err;
}

renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.02;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(52, window.innerWidth / window.innerHeight, 0.08, 900);
camera.position.set(2.2, 3.9, 13.6);
camera.rotation.order = 'YXZ';

const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 4.3, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.enablePan = false;
controls.minDistance = 5.5;
controls.maxDistance = 16;
controls.minPolarAngle = 0.55;
controls.maxPolarAngle = 1.63;
controls.rotateSpeed = 0.55;
controls.zoomSpeed = 0.7;
controls.update();

// ---------------------------------------------------------------------------
// Terrain
// ---------------------------------------------------------------------------

function buildTerrain() {
  const seg = 180;
  const geo = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, seg, seg);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const col = new THREE.Color();
  const cClear = new THREE.Color(1.3, 1.2, 0.82); // sunny meadow
  const cForest = new THREE.Color(0.56, 0.67, 0.5); // shaded forest floor
  const cRim = new THREE.Color(0.42, 0.5, 0.44); // far dark rim
  const cDirt = new THREE.Color(1.24, 0.94, 0.6); // worn patch in the middle
  const cMoss = new THREE.Color(0.82, 0.95, 0.52);

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, terrainHeight(x, z));

    const r = Math.hypot(x, z);
    col
      .copy(cClear)
      .lerp(cForest, smoothstep(CLEARING_RADIUS - 5, CLEARING_RADIUS + 4, r))
      .lerp(cRim, smoothstep(50, FOREST_OUTER, r));
    col.lerp(cDirt, (1 - smoothstep(1.0, 4.4, r)) * 0.5);

    const patch = fbm2(x * 0.09 + 3.1, z * 0.09 - 7.4, 2);
    col.lerp(cMoss, smoothstep(0.5, 0.78, patch) * 0.32);

    const v = 0.9 + 0.2 * noise2(x * 0.33, z * 0.33);
    col.multiplyScalar(v);

    colors[i * 3] = col.r;
    colors[i * 3 + 1] = col.g;
    colors[i * 3 + 2] = col.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();

  const texture = makeGroundTexture(renderer);
  texture.repeat.set(34, 34);

  const material = new THREE.MeshLambertMaterial({ map: texture, vertexColors: true });
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  mesh.name = 'terrain';
  scene.add(mesh);
  return { mesh, material, texture };
}

const terrain = buildTerrain();
const sky = createSky(scene, renderer, camera);
const forest = createForest(scene);
const post = createGodRays(renderer);
const particles = createParticles(scene);
const audio = createAudio();
const wind = createWind();

// ---------------------------------------------------------------------------
// Planting marker (ring on the ground under the candidate spot)
// ---------------------------------------------------------------------------

const marker = new THREE.Group();
{
  const ringGeo = new THREE.RingGeometry(0.72, 0.9, 44);
  ringGeo.rotateX(-Math.PI / 2);
  const dotGeo = new THREE.CircleGeometry(0.1, 16);
  dotGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xb6ff8a,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
  const dotMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  const dot = new THREE.Mesh(dotGeo, dotMat);
  ring.renderOrder = 8;
  dot.renderOrder = 8;
  marker.add(ring, dot);
  marker.visible = false;
  marker.userData = { ring, dot, ringMat, dotMat, ok: true };
  scene.add(marker);
}

const MARKER_OK = new THREE.Color(0xb6ff8a);
const MARKER_BAD = new THREE.Color(0xff7d6b);

// ---------------------------------------------------------------------------
// Terrain ray-march (used for hover picking, planting and the walk crosshair)
// ---------------------------------------------------------------------------

const raycaster = new THREE.Raycaster();
const pointerNdc = new THREE.Vector2();
const hitPoint = new THREE.Vector3();
const hoverPoint = new THREE.Vector3();
const walkTarget = new THREE.Vector3();
let hasHover = false;
let hasWalkTarget = false;
let pointerInside = false;
let pointerDirty = false;
let lastClientX = 0;
let lastClientY = 0;

/** March a ray against the analytic terrain height function. */
function marchTerrain(origin, direction, maxDist, out) {
  const step = 0.4;
  let prevT = 0;
  let prevDiff = origin.y - terrainHeight(origin.x, origin.z);
  if (prevDiff <= 0) return null;

  for (let t = step; t < maxDist; t += step) {
    const x = origin.x + direction.x * t;
    const y = origin.y + direction.y * t;
    const z = origin.z + direction.z * t;
    const diff = y - terrainHeight(x, z);
    if (diff <= 0) {
      let lo = prevT;
      let hi = t;
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) * 0.5;
        const mx = origin.x + direction.x * mid;
        const my = origin.y + direction.y * mid;
        const mz = origin.z + direction.z * mid;
        if (my - terrainHeight(mx, mz) > 0) lo = mid;
        else hi = mid;
      }
      const ht = (lo + hi) * 0.5;
      out.set(origin.x + direction.x * ht, origin.y + direction.y * ht, origin.z + direction.z * ht);
      return out;
    }
    prevT = t;
    if (Math.abs(x) > TERRAIN_SIZE * 0.5 - 2 || Math.abs(z) > TERRAIN_SIZE * 0.5 - 2) break;
  }
  return null;
}

function pickGround(ndc, out) {
  raycaster.setFromCamera(ndc, camera);
  return marchTerrain(raycaster.ray.origin, raycaster.ray.direction, 120, out);
}

const upVec = new THREE.Vector3(0, 1, 0);
const normalVec = new THREE.Vector3();
const camForward = new THREE.Vector3();

function placeMarker(pt) {
  const e = 0.6;
  const nx = terrainHeight(pt.x - e, pt.z) - terrainHeight(pt.x + e, pt.z);
  const nz = terrainHeight(pt.x, pt.z - e) - terrainHeight(pt.x, pt.z + e);
  normalVec.set(nx, 2 * e, nz).normalize();
  marker.position.set(pt.x, terrainHeight(pt.x, pt.z) + 0.08, pt.z);
  marker.quaternion.setFromUnitVectors(upVec, normalVec);

  const check = canPlantHere(pt.x, pt.z);
  const ud = marker.userData;
  ud.ok = check.ok;
  ud.ringMat.color.copy(check.ok ? MARKER_OK : MARKER_BAD);
  ud.dotMat.color.copy(check.ok ? MARKER_OK : MARKER_BAD);
  marker.scale.setScalar(check.ok ? 1 : 0.75);
  return check;
}

function canPlantHere(x, z) {
  const spot = forest.canPlantAt(x, z);
  if (!spot.ok) {
    return {
      ok: false,
      reason: spot.reason === 'too far' ? 'Too far into the woods — plant closer to the glade.' : 'Too close to another tree.',
    };
  }
  if (Math.hypot(x, z) < 1.6) return { ok: false, reason: 'Leave the heart of the glade open.' };
  const cap = QUALITY_COUNTS[currentLevel].planted;
  if (forest.plantedTotal >= cap) {
    return { ok: false, reason: `Sapling limit reached (${cap}) — pick a higher quality to plant more.` };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const params = {
  time: 0.8,
  species: 'pine',
  quality: 'auto',
  mode: 'orbit',
};

const QUALITY_ORDER = ['low', 'medium', 'high'];
const PIXEL_CAPS = { low: 0.85, medium: 1.25, high: 2 };
let currentLevel = 'medium';
let autoLevel = 'medium';
let auto = true;
let qualityCooldown = 0;

const ui = {
  time: $('#time'),
  timeLabel: $('#time-label'),
  windLabel: $('#wind-label'),
  gust: $('#gust'),
  plantedLabel: $('#planted-label'),
  species: $('#species'),
  quality: $('#quality'),
  qualityLabel: $('#quality-label'),
  fps: $('#fps'),
  calls: $('#calls'),
  tris: $('#tris'),
  sound: $('#sound'),
  soundLabel: $('#sound-label'),
  toast: $('#toast'),
  loading: $('#loading'),
  panel: $('#panel'),
  panelToggle: $('#panel-toggle'),
  panelBody: $('#panel-body'),
  modes: $('#modes'),
  hint: $('#hint'),
  lockHint: $('#lock-hint'),
  joystick: $('#joystick'),
  joyKnob: $('#joy-knob'),
  touchPlant: $('#touch-plant'),
  hintOrbit: $('#hint-orbit'),
  hintWalk: $('#hint-walk'),
  modeLabel: $('#mode-label'),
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
  if (t < 0.28) return 'Morning';
  if (t < 0.56) return 'Midday';
  if (t < 0.84) return 'Golden hour';
  if (t < 0.94) return 'Dusk';
  return 'Night';
}

function applyPixelRatio() {
  const cap = PIXEL_CAPS[currentLevel] || 1.25;
  const pr = Math.min(window.devicePixelRatio || 1, cap);
  renderer.setPixelRatio(pr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  post.setSize(window.innerWidth * pr, window.innerHeight * pr);
}

function applyLevel(level, force = false) {
  if (!force && level === currentLevel) return;
  currentLevel = level;
  forest.setQuality(level);
  post.setQuality(level);
  applyPixelRatio();
  updateQualityUI();
  updatePlantedUI();
}

function updateQualityUI() {
  if (ui.qualityLabel) ui.qualityLabel.textContent = auto ? `Auto · ${currentLevel}` : currentLevel;
  if (ui.quality) {
    for (const btn of ui.quality.querySelectorAll('button')) {
      const on = btn.dataset.quality === params.quality;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    }
  }
}

function setQuality(name) {
  params.quality = name;
  if (name === 'auto') {
    auto = true;
  } else {
    auto = false;
  }
  qualityCooldown = 4;
  applyLevel(name === 'auto' ? autoLevel : name);
  updateQualityUI();
}

function updatePlantedUI() {
  if (!ui.plantedLabel) return;
  const cap = QUALITY_COUNTS[currentLevel].planted;
  ui.plantedLabel.textContent = `${forest.plantedTotal} / ${cap} planted`;
}

function selectSpecies(name) {
  params.species = name === 'broadleaf' ? 'broadleaf' : 'pine';
  if (ui.species) {
    for (const btn of ui.species.querySelectorAll('button')) {
      const on = btn.dataset.species === params.species;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    }
  }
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
// First-person walker
// ---------------------------------------------------------------------------

const isCoarse = () => window.matchMedia('(pointer: coarse)').matches;

const walker = {
  x: 0.6,
  z: 9.6,
  feetY: 0,
  yaw: 0.06,
  pitch: 0.02,
  vx: 0,
  vz: 0,
  eye: 1.68,
  bobPhase: 0,
  bobAmt: 0,
  stride: 0,
  stepSide: 1,
  radius: 0.42,
  surface: 0.5,
};
walker.feetY = terrainHeight(walker.x, walker.z);

const keys = new Set();
let mode = 'orbit';
let pointerLocked = false;
let dragLook = false; // fallback / touch drag-look
let lookPointerId = -1;
let lookLastX = 0;
let lookLastY = 0;
let walkClock = 0;

// Saved orbit view so returning from walk mode feels familiar.
const savedOrbit = { pos: camera.position.clone(), target: controls.target.clone() };

const joy = { active: false, id: -1, x: 0, y: 0 };

function setMode(next) {
  if (next !== 'walk' && next !== 'orbit') return;
  if (next === mode) return;
  if (mode === 'orbit') {
    savedOrbit.pos.copy(camera.position);
    savedOrbit.target.copy(controls.target);
  }
  mode = next;
  params.mode = next;
  document.body.classList.toggle('mode-walk', mode === 'walk');
  document.body.classList.toggle('mode-orbit', mode === 'orbit');

  if (ui.modes) {
    for (const btn of ui.modes.querySelectorAll('button')) {
      const on = btn.dataset.mode === mode;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    }
  }
  if (ui.modeLabel) ui.modeLabel.textContent = mode === 'walk' ? 'On foot' : 'Explore freely';

  if (mode === 'walk') {
    controls.enabled = false;
    marker.visible = false;
    hasHover = false;
    // Start in the glade looking at its centre, or keep the current spot if re-entering.
    walker.x = 0.6;
    walker.z = 9.6;
    walker.feetY = terrainHeight(walker.x, walker.z);
    walker.yaw = 0.06;
    walker.pitch = -0.2;
    walker.vx = 0;
    walker.vz = 0;
    walker.stride = 0;
    applyWalkCamera(0);
    // Collapse the control panel while walking so the forest fills the screen.
    if (ui.panel && ui.panelToggle && !ui.panel.classList.contains('collapsed')) {
      ui.panel.classList.add('collapsed');
      ui.panelToggle.textContent = '+';
      ui.panelToggle.setAttribute('aria-expanded', 'false');
      ui.panelToggle.title = 'Show controls';
    }
    if (isCoarse()) {
      toast('Use the stick to walk, drag to look, tap Plant', 3200);
    } else if (!pointerLocked) {
      toast('Click the view to look around · WASD to walk · E to plant', 3600);
    }
  } else {
    releasePointerLock();
    keys.clear();
    joy.active = false;
    camera.position.copy(savedOrbit.pos);
    controls.target.copy(savedOrbit.target);
    controls.enabled = true;
    controls.update();
    marker.visible = false;
    hasWalkTarget = false;
  }
  updateLockHint();
  ensureAudio();
}

function releasePointerLock() {
  if (document.pointerLockElement === canvas) document.exitPointerLock();
  pointerLocked = false;
  dragLook = false;
  lookPointerId = -1;
}

function updateLockHint() {
  if (!ui.lockHint) return;
  const show = mode === 'walk' && !pointerLocked && !isCoarse();
  ui.lockHint.classList.toggle('show', show);
}

function requestLook() {
  if (isCoarse()) return;
  try {
    const p = canvas.requestPointerLock && canvas.requestPointerLock();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        dragLook = true;
        updateLockHint();
      });
    }
  } catch (e) {
    dragLook = true;
    updateLockHint();
  }
}

/** Where the walker's feet are grounded, 0..1 leafy factor for footsteps. */
function surfaceAt(x, z) {
  const r = Math.hypot(x, z);
  const glade = 1 - smoothstep(CLEARING_RADIUS - 4, CLEARING_RADIUS + 2, r);
  const patch = fbm2(x * 0.17 + 9.2, z * 0.17 - 3.4, 2);
  return clamp(0.2 + 0.65 * glade + 0.35 * smoothstep(0.42, 0.7, patch), 0.1, 1);
}

const tmpFwd = new THREE.Vector3();
const tmpRight = new THREE.Vector3();

function applyWalkCamera(dt) {
  const sy = Math.sin(walker.yaw);
  const cy = Math.cos(walker.yaw);
  const bobY = Math.sin(walker.bobPhase * 2) * 0.034 * walker.bobAmt;
  const sway = Math.cos(walker.bobPhase) * 0.022 * walker.bobAmt;
  camera.position.set(
    walker.x + cy * sway,
    walker.feetY + walker.eye + bobY,
    walker.z - sy * sway,
  );
  camera.rotation.set(walker.pitch, walker.yaw, Math.sin(walker.bobPhase) * 0.004 * walker.bobAmt, 'YXZ');
}

function updateWalk(dt) {
  // --- look ---
  let moveX = 0;
  let moveZ = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) moveZ += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) moveZ -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) moveX += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) moveX -= 1;
  if (joy.active) {
    moveX += joy.x;
    moveZ -= joy.y;
  }
  const mag = Math.hypot(moveX, moveZ);
  if (mag > 1) {
    moveX /= mag;
    moveZ /= mag;
  }

  const running = keys.has('ShiftLeft') || keys.has('ShiftRight') || Math.hypot(joy.x, joy.y) > 0.92;
  const maxSpeed = running ? 5.9 : 3.7;
  const sy = Math.sin(walker.yaw);
  const cy = Math.cos(walker.yaw);
  // forward = (-sin yaw, -cos yaw), right = (cos yaw, -sin yaw)
  const wantX = (-sy * moveZ + cy * moveX) * maxSpeed;
  const wantZ = (-cy * moveZ - sy * moveX) * maxSpeed;
  walker.vx = damp(walker.vx, wantX, 9, dt);
  walker.vz = damp(walker.vz, wantZ, 9, dt);

  let nx = walker.x + walker.vx * dt;
  let nz = walker.z + walker.vz * dt;
  const solved = forest.resolveCollision(nx, nz, walker.radius);
  nx = solved.x;
  nz = solved.z;
  // Keep the walker inside the forest bowl.
  const rad = Math.hypot(nx, nz);
  const maxRad = FOREST_OUTER - 4;
  if (rad > maxRad) {
    nx = (nx / rad) * maxRad;
    nz = (nz / rad) * maxRad;
  }
  walker.x = nx;
  walker.z = nz;

  const ground = terrainHeight(walker.x, walker.z);
  walker.feetY = damp(walker.feetY, ground, 14, dt);

  const speed = Math.hypot(walker.vx, walker.vz);
  const moveAmt = clamp(speed / 3.7, 0, 1.5);
  walker.bobAmt = damp(walker.bobAmt, moveAmt, 8, dt);
  walker.bobPhase += speed * dt * (running ? 1.72 : 2.08);

  // --- footsteps + vegetation rustle ---
  if (speed > 0.4) {
    walker.stride += speed * dt;
    walker.surface = damp(walker.surface, surfaceAt(walker.x, walker.z), 3, dt);
    const stepLen = running ? 2.15 : 1.55;
    if (walker.stride >= stepLen) {
      walker.stride -= stepLen;
      walker.stepSide *= -1;
      const side = walker.stepSide * 0.3;
      audio.footstep(walker.surface, running ? 0.85 : 0.45, side);
      if (walker.surface > 0.55 && Math.random() < 0.65) audio.rustle(walker.surface * (running ? 1 : 0.6), side * 1.4);
    }
  } else {
    walker.stride = Math.min(walker.stride, 0.6);
  }

  applyWalkCamera(dt);

  // --- crosshair target on the ground ahead ---
  camera.getWorldDirection(camForward);
  const hit = marchTerrain(camera.position, camForward, 11, walkTarget);
  if (hit && Math.hypot(hit.x - walker.x, hit.z - walker.z) < 11) {
    hasWalkTarget = true;
    marker.visible = true;
    placeMarker(walkTarget);
  } else {
    hasWalkTarget = false;
    marker.visible = false;
  }
}

// ---------------------------------------------------------------------------
// Planting
// ---------------------------------------------------------------------------

function tryPlant() {
  const pt = mode === 'walk' ? (hasWalkTarget ? walkTarget : null) : hasHover ? hoverPoint : null;
  if (!pt) {
    if (mode === 'walk') toast('Aim at the ground in front of you.', 1500);
    return;
  }
  const check = canPlantHere(pt.x, pt.z);
  if (!check.ok) {
    toast(check.reason, 2000);
    return;
  }
  const result = forest.plant(pt.x, pt.z, params.species);
  if (!result.ok) {
    toast(result.reason === 'too far' ? 'Too far into the woods.' : 'Too close to another tree.', 1800);
    return;
  }
  audio.pluck(result.species);
  updatePlantedUI();
  if (forest.plantedTotal % 10 === 0) {
    toast(`${forest.plantedTotal} saplings planted — the glade is filling in.`, 2200);
  }
}

let gustLastTrigger = -100;

function triggerGust(strength = 1) {
  wind.triggerGust(strength);
  // Sweep the whoosh from the side the front is coming from toward the other.
  audio.gust(strength, Math.random() < 0.5 ? -1 : 1);
}

// ---------------------------------------------------------------------------
// UI listeners
// ---------------------------------------------------------------------------

if (ui.time) {
  params.time = parseFloat(ui.time.value);
  if (ui.timeLabel) ui.timeLabel.textContent = timeName(params.time);
  ui.time.addEventListener('input', () => {
    params.time = parseFloat(ui.time.value);
    if (ui.timeLabel) ui.timeLabel.textContent = timeName(params.time);
  });
}

if (ui.gust) {
  ui.gust.addEventListener('click', () => {
    ensureAudio();
    triggerGust(1);
  });
}

if (ui.modes) {
  ui.modes.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-mode]');
    if (btn) setMode(btn.dataset.mode);
  });
}

if (ui.species) {
  ui.species.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-species]');
    if (btn) selectSpecies(btn.dataset.species);
  });
}

if (ui.quality) {
  ui.quality.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-quality]');
    if (btn) setQuality(btn.dataset.quality);
  });
}

if (ui.sound) {
  ui.sound.addEventListener('click', () => {
    audio.toggle();
    updateSoundUI();
  });
}

if (ui.panelToggle && ui.panel && ui.panelBody) {
  ui.panelToggle.addEventListener('click', () => {
    const collapsed = ui.panel.classList.toggle('collapsed');
    ui.panelToggle.textContent = collapsed ? '+' : '–';
    ui.panelToggle.setAttribute('aria-expanded', String(!collapsed));
    ui.panelToggle.title = collapsed ? 'Show controls' : 'Collapse controls';
  });
}

if (ui.lockHint) {
  ui.lockHint.addEventListener('click', () => requestLook());
}

if (ui.touchPlant) {
  ui.touchPlant.addEventListener('click', (e) => {
    e.preventDefault();
    ensureAudio();
    tryPlant();
  });
}

// --- touch joystick --------------------------------------------------------

function moveJoy(e) {
  const r = ui.joystick.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const range = r.width / 2 - 14;
  let dx = (e.clientX - cx) / range;
  let dy = (e.clientY - cy) / range;
  const m = Math.hypot(dx, dy);
  if (m > 1) {
    dx /= m;
    dy /= m;
  }
  joy.x = dx;
  joy.y = dy;
  if (ui.joyKnob) ui.joyKnob.style.transform = `translate(${(dx * range).toFixed(1)}px, ${(dy * range).toFixed(1)}px)`;
}

function endJoy(e) {
  if (e && joy.id !== -1 && e.pointerId !== joy.id) return;
  joy.active = false;
  joy.id = -1;
  joy.x = 0;
  joy.y = 0;
  if (ui.joyKnob) ui.joyKnob.style.transform = 'translate(0px, 0px)';
}

if (ui.joystick) {
  ui.joystick.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    joy.active = true;
    joy.id = e.pointerId;
    try {
      ui.joystick.setPointerCapture(e.pointerId);
    } catch (err) {
      /* ignore */
    }
    moveJoy(e);
  });
  ui.joystick.addEventListener('pointermove', (e) => {
    if (joy.active && joy.id === e.pointerId) moveJoy(e);
  });
  ui.joystick.addEventListener('pointerup', endJoy);
  ui.joystick.addEventListener('pointercancel', endJoy);
}

// ---------------------------------------------------------------------------
// Canvas pointer + look controls
// ---------------------------------------------------------------------------

let downX = 0;
let downY = 0;
let downTime = 0;
let downId = -1;
let dragging = false;

canvas.addEventListener('pointerdown', (e) => {
  ensureAudio();
  if (mode === 'walk') {
    if (e.pointerType === 'touch') {
      lookPointerId = e.pointerId;
      lookLastX = e.clientX;
      lookLastY = e.clientY;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (err) {
        /* ignore */
      }
      return;
    }
    if (pointerLocked) return; // click is handled on pointerup
    if (dragLook) {
      lookPointerId = e.pointerId;
      lookLastX = e.clientX;
      lookLastY = e.clientY;
      return;
    }
    requestLook();
    return;
  }
  downX = e.clientX;
  downY = e.clientY;
  downTime = performance.now();
  downId = e.pointerId;
  dragging = false;
});

canvas.addEventListener('pointermove', (e) => {
  if (mode === 'walk') {
    if (e.pointerId === lookPointerId) {
      const dx = e.clientX - lookLastX;
      const dy = e.clientY - lookLastY;
      lookLastX = e.clientX;
      lookLastY = e.clientY;
      const sens = e.pointerType === 'touch' ? 0.0052 : 0.0034;
      walker.yaw -= dx * sens;
      walker.pitch = clamp(walker.pitch - dy * sens, -1.15, 1.2);
    }
    return;
  }
  lastClientX = e.clientX;
  lastClientY = e.clientY;
  pointerDirty = true;
  pointerInside = true;
  if (downId === e.pointerId && !dragging) {
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 7) dragging = true;
  }
});

canvas.addEventListener('pointerup', (e) => {
  if (mode === 'walk') {
    if (e.pointerId === lookPointerId) {
      lookPointerId = -1;
      return;
    }
    if (e.pointerType !== 'touch' && e.button === 0 && pointerLocked) tryPlant();
    return;
  }
  if (downId !== e.pointerId) return;
  const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
  const held = performance.now() - downTime;
  downId = -1;
  if (!dragging && moved < 7 && held < 600) {
    lastClientX = e.clientX;
    lastClientY = e.clientY;
    pointerInside = true;
    pointerDirty = true;
    updateHover();
    if (hasHover) tryPlant();
  }
});

canvas.addEventListener('pointerleave', () => {
  pointerInside = false;
  if (mode === 'orbit') {
    hasHover = false;
    marker.visible = false;
  }
});

canvas.addEventListener('pointercancel', () => {
  downId = -1;
  dragging = false;
  if (e && e.pointerId === lookPointerId) lookPointerId = -1;
});

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

document.addEventListener('mousemove', (e) => {
  if (mode !== 'walk' || !pointerLocked) return;
  walker.yaw -= e.movementX * 0.0022;
  walker.pitch = clamp(walker.pitch - e.movementY * 0.0022, -1.15, 1.2);
});

document.addEventListener('pointerlockchange', () => {
  pointerLocked = document.pointerLockElement === canvas;
  if (pointerLocked) dragLook = false;
  updateLockHint();
});

document.addEventListener('pointerlockerror', () => {
  dragLook = true;
  updateLockHint();
});

function updateHover() {
  pointerDirty = false;
  if (mode !== 'orbit' || !pointerInside) {
    hasHover = false;
    marker.visible = false;
    return;
  }
  pointerNdc.set((lastClientX / window.innerWidth) * 2 - 1, -(lastClientY / window.innerHeight) * 2 + 1);
  const hit = pickGround(pointerNdc, hitPoint);
  if (hit) {
    hoverPoint.copy(hit);
    hasHover = true;
    marker.visible = true;
    placeMarker(hoverPoint);
  } else {
    hasHover = false;
    marker.visible = false;
  }
}

// ---------------------------------------------------------------------------
// Keyboard
// ---------------------------------------------------------------------------

window.addEventListener('keydown', (e) => {
  const tag = e.target && e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  ensureAudio();
  if (mode === 'walk' && ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight'].includes(e.code)) {
    keys.add(e.code);
  }
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  const key = e.key.toLowerCase();
  if (key === 'g') {
    triggerGust(1);
  } else if (key === 'm') {
    audio.toggle();
    updateSoundUI();
  } else if (key === 'v' || key === 'c') {
    setMode(mode === 'walk' ? 'orbit' : 'walk');
  } else if (key === 'p' || key === 'b') {
    selectSpecies(params.species === 'pine' ? 'broadleaf' : 'pine');
    toast(`${params.species === 'pine' ? 'Pine' : 'Broadleaf'} sapling selected`, 1300);
  } else if (key === 'e' || (key === ' ' && mode === 'walk')) {
    if (mode === 'walk') {
      e.preventDefault();
      tryPlant();
    }
  } else if (key === '1') setQuality('low');
  else if (key === '2') setQuality('medium');
  else if (key === '3') setQuality('high');
  else if (key === '0' || key === 'a') setQuality('auto');
});

window.addEventListener('keyup', (e) => {
  keys.delete(e.code);
});
window.addEventListener('blur', () => keys.clear());

// ---------------------------------------------------------------------------
// Resize
// ---------------------------------------------------------------------------

function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  applyPixelRatio();
}
window.addEventListener('resize', onResize);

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
let prevGustLevel = 0;
let lastWhoosh = -10;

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

function frame() {
  timer.update();
  // Raw delta feeds the FPS meter; the clamped delta keeps motion stable after a slow frame.
  const rawDt = timer.getDelta();
  const dt = Math.min(rawDt, 0.05);
  elapsed = timer.getElapsed();

  // --- procedural wind simulation ---
  wind.update(dt, elapsed);

  // --- camera / player ---
  if (mode === 'walk') {
    updateWalk(dt);
  } else {
    if (pointerDirty) updateHover();
    controls.update();
  }

  forest.updatePlanted(dt);

  // --- sky / light ---
  sky.applyTime(params.time, elapsed);
  sky.follow(camera);
  const st = sky.state;

  // --- the walker (or hover marker) pushes plants and particles aside ---
  if (mode === 'walk') wind.setPlayer(walker.x, walker.z);
  else if (hasHover) wind.setPlayer(hoverPoint.x, hoverPoint.z);
  else wind.clearPlayer();

  // --- ambient gusts get a whoosh when a front reaches the glade ---
  if (wind.state.gust - prevGustLevel > 0.16 && elapsed - lastWhoosh > 2.5) {
    audio.gust(0.5);
    lastWhoosh = elapsed;
  }
  prevGustLevel = wind.state.gust;

  particles.update(dt, elapsed, st.night, st.rays, renderer.getPixelRatio(), wind.state);
  audio.update(clamp(wind.state.wind, 0, 2), st.night);

  // --- marker pulse ---
  if (marker.visible) {
    const pulse = 1 + Math.sin(elapsed * 3.2) * 0.055;
    marker.scale.setScalar(pulse * (marker.userData.ok ? 1 : 0.75));
    marker.userData.ringMat.opacity = 0.72 + 0.22 * Math.sin(elapsed * 3.2 + 0.6);
  }

  if (ui.windLabel && frames % 12 === 0) ui.windLabel.textContent = wind.state.label;

  // --- render: scene -> procedural god rays -> composite ---
  post.render(scene, camera, elapsed, st.rays, st.sunDir, st.sunColor, st.night, wind.state);

  // --- fps / auto quality ---
  frames++;
  sampleTime += rawDt;
  if (sampleTime >= 0.5) {
    const fps = frames / sampleTime;
    autoAdjust(sampleTime, fps);
    if (ui.fps) ui.fps.textContent = String(Math.round(fps));
    if (ui.calls) ui.calls.textContent = String(post.stats.calls);
    if (ui.tris) ui.tris.textContent = `${Math.round(post.stats.triangles / 1000)}k`;
    frames = 0;
    sampleTime = 0;
  }

  // --- hide the loading veil after the first frames ---
  if (elapsed > 0.4 && ui.loading && !ui.loading.classList.contains('done')) {
    ui.loading.classList.add('done');
    window.setTimeout(() => ui.loading.remove(), 900);
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

document.body.classList.add('mode-orbit');
applyLevel(autoLevel, true);
setQuality(params.quality);
selectSpecies(params.species);
updatePlantedUI();
updateSoundUI();
updateQualityUI();
updateLockHint();
sky.applyTime(params.time, 0);
sky.follow(camera);

// Expose a tiny debug handle for the console.
window.elderwood = {
  scene,
  camera,
  renderer,
  controls,
  forest,
  sky,
  post,
  particles,
  audio,
  wind,
  params,
  marker,
  walker,
  triggerGust,
  setMode,
  get mode() {
    return mode;
  },
  get hasHover() {
    return hasHover;
  },
  get hasWalkTarget() {
    return hasWalkTarget;
  },
  debug: {
    get pointerInside() {
      return pointerInside;
    },
    get pointerDirty() {
      return pointerDirty;
    },
    get downId() {
      return downId;
    },
    get dragging() {
      return dragging;
    },
    get pointerLocked() {
      return pointerLocked;
    },
    get dragLook() {
      return dragLook;
    },
    tryPlant,
    keys,
    canPlantHere,
    walkTarget,
  },
};

renderer.setAnimationLoop(frame);
