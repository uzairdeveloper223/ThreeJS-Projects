// Alpine scenery: snow-dusted subalpine firs, glacier-worn boulders, shoreline
// rocks and tufted meadow grass. Everything is procedural geometry, merged
// into a handful of variants and drawn with InstancedMesh.
import * as THREE from 'three';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import { terrainHeight, terrainSlope, LAKE, FALLS, upperStreamX, outflowStreamX, SNOW_LINE } from './terrain.js';
import { clamp, lerp, smoothstep, mulberry32, noise2, fbm2 } from './util.js';

const TAU = Math.PI * 2;

const QUALITY_COUNTS = {
  low: { pines: 240, rocks: 44, grass: 700 },
  medium: { pines: 480, rocks: 84, grass: 1500 },
  high: { pines: 720, rocks: 130, grass: 2400 },
};

const SNOW = new THREE.Color(0xf2f6fb);

function prep(geo) {
  // Merge-friendly: non-indexed, position + normal + color only.
  const g = geo.index ? geo.toNonIndexed() : geo;
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'color') g.deleteAttribute(name);
  }
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}

function paint(geo, fn) {
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    fn(pos.getX(i), pos.getY(i), pos.getZ(i), c, i);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function merge(parts) {
  const g = BufferGeometryUtils.mergeGeometries(parts, false);
  g.computeBoundingSphere();
  return g;
}

/** Snow whiten: lerp a colour toward snow by k. */
function dust(c, k) {
  if (k <= 0) return c;
  return c.lerp(SNOW, clamp(k, 0, 1));
}

// ---------------------------------------------------------------------------
// Subalpine fir
// ---------------------------------------------------------------------------

function makePineVariant(seed) {
  const rnd = mulberry32(seed);
  const parts = [];
  const trunkH = 9.5 + rnd() * 6.5;
  const leanX = (rnd() - 0.5) * 0.9;
  const leanZ = (rnd() - 0.5) * 0.9;
  const curve = 0.5 + rnd();

  const trunk = prep(new THREE.CylinderGeometry(0.1, 0.36, trunkH, 7, 6, true).translate(0, trunkH / 2, 0));
  {
    const pos = trunk.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const t = y / trunkH;
      const flare = 1 + (1 - smoothstep(0, 0.14, t)) * 0.55;
      const bx = leanX * t * t + Math.sin(t * curve * Math.PI) * 0.1;
      const bz = leanZ * t * t + Math.cos(t * curve * Math.PI + 0.5) * 0.08;
      pos.setXYZ(i, x * flare + bx, y, z * flare + bz);
    }
    trunk.computeVertexNormals();
  }
  paint(trunk, (x, y, z, c) => {
    const t = clamp(y / trunkH, 0, 1);
    const n = noise2(x * 7 + seed, y * 3 + z * 7);
    c.setHex(0x46372b).multiplyScalar(0.62 + 0.4 * t + 0.16 * n);
    // A little snow packed on the windward side and root flare.
    dust(c, smoothstep(0.72, 0.98, n) * 0.22 * (1 - t) + smoothstep(0.9, 1, t) * 0.12);
  });
  parts.push(trunk);

  const bendAt = (y) => {
    const t = clamp(y / trunkH, 0, 1);
    return [leanX * t * t, leanZ * t * t];
  };

  // Foliage: narrow spire of ragged, drooping bough tiers that shrink quickly
  // toward the top. Snow settles on the upper, outward-facing surfaces.
  const tiers = 9 + Math.floor(rnd() * 4);
  const baseY = 1.35 + rnd() * 0.8;
  const topY = trunkH + 0.55 + rnd() * 0.35;
  const maxR = 2.0 + rnd() * 0.85;
  const palette = [0x10261a, 0x14301e, 0x183822, 0x1c4027, 0x22482c, 0x285032, 0x305838];
  const shapeB = rnd() * 10;

  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1);
    const y = lerp(baseY, topY, Math.pow(t, 0.9));
    // Spire outline: widest low down, tapering to a needle point.
    const r = maxR * (1 - 0.94 * Math.pow(t, 0.82)) * (0.86 + rnd() * 0.26);
    const span = (topY - baseY) / (tiers - 1);
    const h = span * (1.7 - 0.4 * t) * (0.85 + rnd() * 0.3);
    const [bx, bz] = bendAt(y);
    const teeth = 5 + Math.floor(rnd() * 3);
    const phase = rnd() * TAU;
    const droopSide = rnd() * TAU;
    const snowT = clamp(0.08 + 0.42 * t + rnd() * 0.22, 0, 0.74);
    const seedI = seed + i * 7.31;

    const cone = prep(new THREE.ConeGeometry(r, h, 11, 2, true).translate(0, y, 0));
    {
      const pos = cone.attributes.position;
      for (let v = 0; v < pos.count; v++) {
        let vx = pos.getX(v);
        const vy = pos.getY(v);
        let vz = pos.getZ(v);
        const a = Math.atan2(vz, vx);
        const rel = clamp((vy - (y - h / 2)) / h, 0, 1);
        const teethK = 1 + 0.24 * Math.sin(a * teeth + phase) + 0.12 * Math.sin(a * (teeth + 3) + shapeB - i * 0.9);
        const k = lerp(1, teethK, 1 - rel);
        vx *= k;
        vz *= k;
        let dy = 0;
        if (rel < 0.5) {
          const drop = 0.55 + 0.45 * Math.sin(a - droopSide + i * 0.6);
          dy = -0.2 * r * drop * (1 - rel) + 0.035 * r * Math.sin(a * teeth + phase + 1.2);
        } else {
          dy = -0.04 * r * Math.sin(a * teeth + phase + 2.2);
        }
        pos.setXYZ(v, vx + bx, vy + dy, vz + bz);
      }
      cone.computeVertexNormals();
    }
    {
      const nrm = cone.attributes.normal;
      const pos = cone.attributes.position;
      paint(cone, (vx, vy, vz, c, vi) => {
        const rel = clamp((vy - (y - h / 2)) / (h * 1.15), 0, 1);
        const a = Math.atan2(vz - bz, vx - bx);
        const rad = clamp(Math.hypot(vx - bx, vz - bz) / Math.max(0.001, r), 0, 1.15);
        const shade = 0.36 + 0.5 * rel + 0.24 * rad + 0.1 * Math.sin(a * 4 + seedI);
        c.setHex(palette[Math.min(palette.length - 1, Math.floor((i / tiers) * (palette.length - 1) + 0.5))]);
        c.multiplyScalar(shade);
        // Snow settles only on the outward, upward-facing tops of the boughs:
        // the shaded underside and inner skirt stay deep green.
        const up = nrm.getY(vi);
        const n = fbm2(vx * 0.7 + seedI, vz * 0.7 - vy * 0.4, 2);
        const snow = smoothstep(0.42, 0.9, up + (n - 0.5) * 0.6) * snowT * (0.3 + 0.7 * rel);
        dust(c, snow);
      });
    }
    parts.push(cone);

    // Stray boughs poking past the skirt break the spire silhouette.
    const strays = i < tiers - 1 ? Math.floor(rnd() * 2.4) : 0;
    for (let s = 0; s < strays; s++) {
      const sa = rnd() * TAU;
      const sl = r * (0.42 + rnd() * 0.28);
      const sr = 0.22 + r * 0.08;
      const sh = Math.min(h * (0.5 + rnd() * 0.3), r * 0.6);
      const bough = prep(new THREE.ConeGeometry(sr, sh, 5, 1, true).translate(0, sh / 2, 0));
      bough.rotateZ(-(Math.PI / 2 - 0.66 - rnd() * 0.28));
      bough.rotateY(sa);
      bough.translate(bx + Math.cos(sa) * sl, y - 0.04 * r - rnd() * 0.12, bz + Math.sin(sa) * sl);
      bough.computeVertexNormals();
      const nrm = bough.attributes.normal;
      const tintK = 0.9 + rnd() * 0.28;
      const hex = palette[Math.min(palette.length - 1, Math.floor((i / tiers) * (palette.length - 1) + 1))];
      paint(bough, (x, yy, z, c, vi) => {
        c.setHex(hex).multiplyScalar(tintK);
        dust(c, smoothstep(0.35, 0.85, nrm.getY(vi)) * snowT * 0.7);
      });
      parts.push(bough);
    }
  }
  return merge(parts);
}

// ---------------------------------------------------------------------------
// Boulders
// ---------------------------------------------------------------------------

function makeRockVariant(seed) {
  const rnd = mulberry32(seed);
  const parts = [];
  const lumps = 1 + Math.floor(rnd() * 2);
  for (let i = 0; i < lumps; i++) {
    const s = i === 0 ? 1 : 0.45 + rnd() * 0.3;
    const g = new THREE.IcosahedronGeometry(1, 1); // already non-indexed
    const pos = g.attributes.position;
    const sx = s * (0.8 + rnd() * 0.5);
    const sy = s * (0.55 + rnd() * 0.3);
    const sz = s * (0.8 + rnd() * 0.5);
    const ox = i === 0 ? 0 : (rnd() - 0.5) * 1.3;
    const oz = i === 0 ? 0 : (rnd() - 0.5) * 1.3;
    // Quantise positions toward a coarse cell grid for a chiselled, faceted look.
    for (let v = 0; v < pos.count; v++) {
      const nx = pos.getX(v), ny = pos.getY(v), nz = pos.getZ(v);
      const strata = Math.sin(ny * 6.5 + nx * 2.4 + seed + i) * 0.06 + Math.sin(nz * 4.8 - ny * 3.1 + seed * 0.7) * 0.05;
      let k = 1 + 0.2 * (fbm2(nx * 1.4 + seed, nz * 1.4 + ny * 1.1 + i, 2) - 0.5) * 2 + strata;
      if (ny < -0.3) k *= 1 - (-0.3 - ny) * 0.45;
      pos.setXYZ(v, nx * sx * k + ox, ny * sy * k, nz * sz * k + oz);
    }
    g.computeVertexNormals();
    const nrm = g.attributes.normal;
    paint(g, (x, y, z, c, vi) => {
      const n = fbm2(x * 2.3 + seed, z * 2.3 + y * 2.1, 2);
      const n2 = noise2(x * 6.1 + seed * 2, z * 6.1 - y * 3.3);
      c.setRGB(0.25, 0.26, 0.275).multiplyScalar(0.66 + 0.56 * n + 0.14 * n2);
      if (n > 0.6) c.lerp(new THREE.Color(0.42, 0.42, 0.37), (n - 0.6) * 2.2); // pale lichen
      // Mossy damp base.
      c.lerp(new THREE.Color(0.2, 0.27, 0.16), smoothstep(-0.1, -0.55, y / (sy * 1.4)) * 0.55);
      // Snow cap on upward faces.
      const up = nrm.getY(vi);
      dust(c, smoothstep(0.6, 0.93, up + (n2 - 0.5) * 0.38) * 0.6);
    });
    parts.push(g);
  }
  return merge(parts);
}

// ---------------------------------------------------------------------------
// Grass tufts
// ---------------------------------------------------------------------------

function makeGrassVariant(seed) {
  const rnd = mulberry32(seed);
  const positions = [];
  const colors = [];
  const c = new THREE.Color();
  const blades = 10 + Math.floor(rnd() * 5);
  for (let b = 0; b < blades; b++) {
    const h = 0.28 + rnd() * 0.42;
    const lean = 0.12 + rnd() * 0.34;
    const curve = 0.6 + rnd() * 0.8;
    const w0 = 0.022 + rnd() * 0.016;
    const ang = rnd() * TAU;
    const ox = (rnd() - 0.5) * 0.3;
    const oz = (rnd() - 0.5) * 0.3;
    const dx = Math.cos(ang);
    const dz = Math.sin(ang);
    const px = -dz;
    const pz = dx;
    const hue = 0.2 + rnd() * 0.07;
    const rows = 4;
    const ring = [];
    for (let r = 0; r <= rows; r++) {
      const v = r / rows;
      // Blade centreline bends outward along `lean`.
      const off = lean * (v * v * 0.7 + curve * 0.3 * v * v * v);
      const cy = h * (v - 0.18 * v * v * v * curve);
      const cx = ox + dx * off;
      const cz = oz + dz * off;
      const w = w0 * (1 - v * 0.9) * (r === rows ? 0.05 : 1);
      ring.push([cx - px * w, cy, cz - pz * w, cx + px * w, cy, cz + pz * w, v]);
    }
    for (let r = 0; r < rows; r++) {
      const a = ring[r];
      const b2 = ring[r + 1];
      const quad = [
        [a[0], a[1], a[2], a[6]],
        [a[3], a[4], a[5], a[6]],
        [b2[0], b2[1], b2[2], b2[6]],
        [b2[3], b2[4], b2[5], b2[6]],
      ];
      for (const tri of [quad[0], quad[2], quad[1], quad[1], quad[2], quad[3]]) {
        positions.push(tri[0], tri[1], tri[2]);
        const v = tri[3];
        c.setHSL(hue + 0.03 * v, 0.42 - 0.08 * v, 0.13 + 0.3 * v);
        // A little frost/snow at the tips of some blades.
        if (rnd() < 0.14) dust(c, smoothstep(0.55, 1, v) * 0.5);
        colors.push(c.r, c.g, c.b);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

// ---------------------------------------------------------------------------
// Wind sway for instanced foliage
// ---------------------------------------------------------------------------

function addWindSway(material, uniforms, { heightRef = 1, strength = 1, flutter = 0 } = {}) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWindDir = uniforms.uWindDir;
    shader.uniforms.uWind = uniforms.uWind;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform vec2 uWindDir;
        uniform float uWind;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          // Per-instance phase from the instance origin so trees move out of step.
          vec3 iOrigin = vec3( instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2] );
          float phase = iOrigin.x * 0.37 + iOrigin.z * 0.29;
          float hgt = max( transformed.y - ${heightRef.toFixed(2)}, 0.0 ) * ${strength.toFixed(3)};
          float sway = uWind * ( 0.55 + 0.45 * sin( uTime * 0.8 + phase ) + 0.25 * sin( uTime * 2.1 + phase * 1.7 ) );
          float bend = hgt * hgt * 0.012;
          transformed.x += uWindDir.x * sway * bend;
          transformed.z += uWindDir.y * sway * bend;
          ${flutter > 0 ? `float fl = sin( uTime * 5.2 + phase * 3.0 + transformed.x * 1.7 + transformed.y * 2.3 ) * ${flutter.toFixed(3)} * hgt * ( 0.35 + uWind );
          transformed.x += uWindDir.x * fl; transformed.z += uWindDir.y * fl;` : ''}
        }`,
      );
  };
  material.customProgramCacheKey = () => 'alpine-sway-' + heightRef + '-' + strength + '-' + flutter;
}

// ---------------------------------------------------------------------------
// Placement
// ---------------------------------------------------------------------------

function inLake(x, z, pad = 1) {
  return Math.hypot((x - LAKE.x) / LAKE.rx, (z - LAKE.z) / LAKE.rz) < pad;
}

function nearStreams(x, z, pad = 4.5) {
  if (z < FALLS.lipZ + 2 && Math.abs(x - upperStreamX(z)) < pad) return true;
  if (z > 17 && Math.abs(x - outflowStreamX(z)) < pad + 1.5) return true;
  // Plunge pool apron.
  if (Math.hypot(x - FALLS.x, z - (FALLS.poolZ + 1)) < 7) return true;
  return false;
}

// The home camera sits on the south-east shore looking north across the tarn.
// Keep that wedge of meadow open (it also lets the camera pull back to zoom
// out along the same bearing) so nothing tall ever blocks the opening view.
function inForeground(x, z) {
  if (z > 20 && z < 50 && x > 0 && x < 38) return true;
  const dx = 0.3;
  const dz = 0.954;
  const px = x - 17;
  const pz = z - 42;
  const t = Math.max(0, px * dx + pz * dz);
  if (t < 48) {
    const cx = px - dx * t;
    const cz = pz - dz * t;
    if (Math.hypot(cx, cz) < 11) return true;
  }
  return false;
}

function isFree(x, z, opts = {}) {
  const { allowWater = false, maxSlope = 1.15, minH = 0.55, maxH = 999 } = opts;
  const h = terrainHeight(x, z);
  if (!allowWater && (h < minH || h > maxH)) return false;
  if (terrainSlope(x, z) > maxSlope) return false;
  if (!allowWater && inLake(x, z, 1.03)) return false;
  if (nearStreams(x, z)) return false;
  return true;
}

export function createScenery(scene, initialLevel = 'medium') {
  const group = new THREE.Group();
  group.name = 'scenery';
  scene.add(group);

  const windUniforms = {
    uTime: { value: 0 },
    uWindDir: { value: new THREE.Vector2(0.7, -0.4) },
    uWind: { value: 0.3 },
  };

  // ---------------- variants ----------------
  const pineGeos = [11, 29, 47, 83].map((s) => makePineVariant(s));
  const rockGeos = [5, 17, 31, 53].map((s) => makeRockVariant(s));
  const grassGeos = [9, 41].map((s) => makeGrassVariant(s));

  // ---------------- deterministic placement lists ----------------
  const rnd = mulberry32(20260117);

  // Pines: clustered on the valley floor and lower slopes, thinning toward the
  // treeline, never on scree or in the lake.
  const pineSpots = [];
  let guard = 0;
  while (pineSpots.length < QUALITY_COUNTS.high.pines && guard++ < 60000) {
    const ang = rnd() * TAU;
    const rad = 26 + Math.pow(rnd(), 0.8) * 118;
    const x = LAKE.x + Math.cos(ang) * rad * 1.12;
    const z = LAKE.z + Math.sin(ang) * rad * 0.98 - 4;
    if (Math.abs(x) > 150 || Math.abs(z) > 148) continue;
    if (!isFree(x, z, { minH: 0.7, maxSlope: 0.95, maxH: 26 })) continue;
    const h = terrainHeight(x, z);
    // Treeline: density falls off with altitude, and clumps from noise.
    const alt = 1 - smoothstep(9, 25, h);
    const clump = fbm2(x * 0.035 + 7.1, z * 0.035 - 2.3, 3);
    const dens = alt * smoothstep(0.36, 0.62, clump + alt * 0.22);
    if (rnd() > dens + 0.06) continue;
    // Keep the immediate foreground (south meadow by the river mouth) clear.
    if (z > 22 && Math.abs(x - outflowStreamX(z)) < 9) continue;
    if (inForeground(x, z)) continue;
    // Keep trunks off the cliff rim so no tree overhangs the drop.
    if (z > -36.5 && z < -28.5 && Math.abs(x - FALLS.x) < 46) continue;
    // Open the view corridor up the valley: keep the plateau around the
    // upper stream and directly behind the waterfall mostly clear so the
    // snow-lit peaks read above the treetops.
    if (z < -31 && Math.abs(x - FALLS.x) < 13) continue;
    if (z < -33 && Math.abs(x) < 34) {
      const corridor = fbm2(x * 0.05 + 11.3, z * 0.05 - 7.7, 2);
      if (corridor < 0.56) continue;
    }
    pineSpots.push({ x, z, y: h - 0.15, scale: 0.62 + rnd() * 0.62 + alt * 0.25, rot: rnd() * TAU, tint: 0.82 + rnd() * 0.3 });
  }

  // Boulders: shoreline, cliff apron, and scattered erratics.
  const rockSpots = [];
  // Hero rocks framing the waterfall.
  const hero = [
    { x: FALLS.x - 5.2, z: -29.2, s: 2.3, yaw: 0.4 },
    { x: FALLS.x + 5.6, z: -28.6, s: 2.6, yaw: 2.1 },
    { x: FALLS.x - 3.9, z: -26.4, s: 1.3, yaw: 1.2 },
    { x: FALLS.x + 4.4, z: -26.0, s: 1.15, yaw: 3.9 },
    { x: FALLS.x + 2.6, z: -25.3, s: 0.8, yaw: 0.9 },
  ];
  for (const hRock of hero) {
    const h = terrainHeight(hRock.x, hRock.z);
    if (h < 0.9) rockSpots.push({ x: hRock.x, z: hRock.z, y: Math.max(h, -0.25), scale: hRock.s, rot: hRock.yaw, tint: 0.85 + rnd() * 0.2, tilt: 0.15 });
  }
  // Hero rocks sit at the head of rockSpots and are never culled by quality.
  const heroN = rockSpots.length;
  // Shoreline ring.
  for (let i = 0; i < 46; i++) {
    const ang = rnd() * TAU;
    const e = 0.98 + rnd() * 0.16;
    const x = LAKE.x + Math.cos(ang) * LAKE.rx * e;
    const z = LAKE.z + Math.sin(ang) * LAKE.rz * e;
    const h = terrainHeight(x, z);
    if (h < -0.5 || h > 1.4) continue;
    if (nearStreams(x, z, 3.5)) continue;
    if (z > 19 && Math.abs(x - outflowStreamX(z)) < 6) continue;
    rockSpots.push({ x, z, y: h - 0.12, scale: 0.45 + rnd() * 1.1, rot: rnd() * TAU, tint: 0.82 + rnd() * 0.3, tilt: (rnd() - 0.5) * 0.35 });
  }
  // Valley and slope erratics.
  guard = 0;
  while (rockSpots.length < QUALITY_COUNTS.high.rocks && guard++ < 8000) {
    const x = (rnd() - 0.5) * 230;
    const z = (rnd() - 0.5) * 230 - 6;
    if (!isFree(x, z, { minH: 0.5, maxSlope: 1.5, maxH: 46 })) continue;
    const h = terrainHeight(x, z);
    const big = rnd() < 0.2;
    const scale = (big ? 1.3 : 0.45) + rnd() * (big ? 1.6 : 0.9);
    if (inForeground(x, z) && scale > 0.7) continue;
    rockSpots.push({ x, z, y: h - (big ? 0.3 : 0.12), scale, rot: rnd() * TAU, tint: 0.8 + rnd() * 0.3, tilt: (rnd() - 0.5) * 0.4 });
  }

  // Grass tufts: lush meadow around the tarn below the snow line.
  const grassSpots = [];
  guard = 0;
  while (grassSpots.length < QUALITY_COUNTS.high.grass && guard++ < 50000) {
    const ang = rnd() * TAU;
    const rad = 20 + Math.pow(rnd(), 0.7) * 62;
    const x = LAKE.x + Math.cos(ang) * rad;
    const z = LAKE.z + Math.sin(ang) * rad * 0.92;
    if (!isFree(x, z, { minH: 0.35, maxSlope: 0.85, maxH: 19 })) continue;
    const patch = fbm2(x * 0.06 + 1.9, z * 0.06 - 4.4, 2);
    if (rnd() > smoothstep(0.3, 0.6, patch) + 0.15) continue;
    grassSpots.push({ x, z, y: terrainHeight(x, z) - 0.02, scale: 0.75 + rnd() * 0.75, rot: rnd() * TAU, tint: 0.85 + rnd() * 0.3 });
  }

  // ---------------- instanced meshes ----------------
  const dummy = new THREE.Object3D();
  const cTint = new THREE.Color();
  const meshes = [];

  function makeInstanced(geo, material, spots, { tilt = 0, castShadow = true, receiveShadow = true } = {}) {
    const mesh = new THREE.InstancedMesh(geo, material, Math.max(1, spots.length));
    mesh.count = spots.length;
    for (let i = 0; i < spots.length; i++) {
      const s = spots[i];
      dummy.position.set(s.x, s.y, s.z);
      dummy.rotation.set((s.tilt || 0) + (tilt ? (rnd() - 0.5) * tilt : 0), s.rot, tilt ? (rnd() - 0.5) * tilt : 0);
      dummy.scale.setScalar(s.scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      cTint.setScalar(s.tint ?? 1);
      mesh.setColorAt(i, cTint);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.frustumCulled = false;
    group.add(mesh);
    meshes.push(mesh);
    return mesh;
  }

  // Pines.
  const pineMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  addWindSway(pineMat, windUniforms, { heightRef: 1.8, strength: 1.0 });
  const pineBuckets = pineGeos.map(() => []);
  pineSpots.forEach((s, i) => pineBuckets[i % pineGeos.length].push(s));
  pineBuckets.forEach((bucket, i) => makeInstanced(pineGeos[i], pineMat, bucket));

  // Rocks (no wind).
  const rockMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const rockBuckets = rockGeos.map(() => []);
  rockSpots.forEach((s, i) => rockBuckets[i % rockGeos.length].push(s));
  rockBuckets.forEach((bucket, i) => makeInstanced(rockGeos[i], rockMat, bucket, { tilt: 0.18 }));

  // Grass.
  const grassMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  addWindSway(grassMat, windUniforms, { heightRef: 0.02, strength: 1.0, flutter: 0.018 });
  const grassBuckets = grassGeos.map(() => []);
  grassSpots.forEach((s, i) => grassBuckets[i % grassGeos.length].push(s));
  grassBuckets.forEach((bucket, i) => makeInstanced(grassGeos[i], grassMat, bucket, { castShadow: false }));

  // Each mesh's spots list is sorted front-to-back-ish by distance from the
  // lake so lower quality presets (fewer instances) keep the most visible ones.
  const centroid = new THREE.Vector3(0, 2, -8);

  function sortSpots(spots) {
    return spots.slice().sort((a, b) => {
      const da = Math.hypot(a.x - centroid.x, a.z - centroid.z) / (a.scale || 1);
      const db = Math.hypot(b.x - centroid.x, b.z - centroid.z) / (b.scale || 1);
      return da - db;
    });
  }

  function setQuality(level) {
    const counts = QUALITY_COUNTS[level] || QUALITY_COUNTS.medium;
    const bucketize = (source, n, buckets) => {
      const lists = buckets.map(() => []);
      sortSpots(source).slice(0, n).forEach((s, i) => lists[i % lists.length].push(s));
      return lists;
    };
    const pLists = bucketize(pineSpots, counts.pines, pineGeos);
    // Rocks: hero rocks always stay; the rest are sorted by proximity and scale.
    const heroSpots = rockSpots.slice(0, heroN);
    const restSpots = sortSpots(rockSpots.slice(heroN)).slice(0, Math.max(0, counts.rocks - heroSpots.length));
    const rockSorted = heroSpots.concat(restSpots);
    const rLists = rockGeos.map(() => []);
    rockSorted.forEach((s, i) => rLists[i % rLists.length].push(s));
    const gLists = bucketize(grassSpots, counts.grass, grassGeos);

    const fill = (mesh, list) => {
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        dummy.position.set(s.x, s.y, s.z);
        dummy.rotation.set(s.tilt || 0, s.rot, 0);
        dummy.scale.setScalar(s.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        cTint.setScalar(s.tint ?? 1);
        mesh.setColorAt(i, cTint);
      }
      mesh.count = list.length;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    };
    const nP = pineBuckets.length;
    const nR = rockBuckets.length;
    for (let i = 0; i < nP; i++) fill(meshes[i], pLists[i]);
    for (let i = 0; i < nR; i++) fill(meshes[nP + i], rLists[i]);
    for (let i = 0; i < grassBuckets.length; i++) fill(meshes[nP + nR + i], gLists[i]);
    currentCounts = { pines: Math.min(pineSpots.length, counts.pines), rocks: rockSorted.length, grass: Math.min(grassSpots.length, counts.grass) };
  }

  let currentCounts = { pines: 0, rocks: 0, grass: 0 };

  function update(time, wind) {
    windUniforms.uTime.value = time;
    if (wind) {
      windUniforms.uWindDir.value.set(wind.dirX, wind.dirZ);
      windUniforms.uWind.value = wind.wind;
    }
  }

  setQuality(initialLevel);

  return {
    group,
    setQuality,
    update,
    get counts() {
      return currentCounts;
    },
    variants: { pines: pineGeos.length, rocks: rockGeos.length, grass: grassGeos.length },
  };
}
