// Forest: procedural tree/f Fern/grass/rock geometry with per-tree variants,
// a shared procedural wind shader, trampling, instanced placement and planting.
// One draw call per species variant; every tree variant is a different model.
import * as THREE from 'three';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32, clamp, smoothstep, lerp } from './util.js';
import { terrainHeight, terrainSlope, FOREST_INNER, FOREST_OUTER, CLEARING_RADIUS } from './terrain.js';
import { windUniforms, WIND_GLSL } from './wind.js';

const TAU = Math.PI * 2;
const MAX_PLANTED = 40;
const PINE_VARIANTS = 6;
const BROAD_VARIANTS = 6;
const SMALL_VARIANTS = 4; // ferns, grass, flowers, rocks, mushrooms

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

function prep(geo) {
  return geo.index ? geo.toNonIndexed() : geo;
}

/** Paint a per-vertex colour computed from the vertex position. */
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
  // Ribbons are indexed while primitives are pre-expanded; expand everything
  // when a model mixes both so the attributes line up. Stored normals survive.
  const indexed = parts.some((p) => p.index);
  const plain = parts.some((p) => !p.index);
  if (indexed && plain) parts = parts.map((p) => (p.index ? p.toNonIndexed() : p));
  const g = BufferGeometryUtils.mergeGeometries(parts, false);
  g.computeBoundingSphere();
  return g;
}

/** Build a tapered ribbon from spine points [x, y, z, halfWidth]. */
function makeStrip(spine, widthAxis) {
  const ax = widthAxis === 'z' ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
  const positions = [];
  const uvs = [];
  const indices = [];
  const n = spine.length;
  for (let i = 0; i < n; i++) {
    const [x, y, z, w] = spine[i];
    const v = i / (n - 1);
    positions.push(x - ax.x * w, y, z - ax.z * w);
    positions.push(x + ax.x * w, y, z + ax.z * w);
    uvs.push(0.15, v, 0.85, v);
  }
  for (let i = 0; i < n - 1; i++) {
    const a = i * 2;
    indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** A tapered cylinder stretched between two points. */
function cylinderBetween(ax, ay, az, bx, by, bz, r0, r1, sides = 5) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const len = Math.hypot(dx, dy, dz);
  const geo = new THREE.CylinderGeometry(r1, r0, len, sides, 1, true);
  geo.translate(0, len / 2, 0);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx, dy, dz).normalize());
  geo.applyQuaternion(q);
  geo.translate(ax, ay, az);
  return prep(geo);
}

/** Cheap deterministic sin-noise so vertex displacement stays continuous. */
function wobble(x, y, z, seed) {
  return (
    Math.sin(x * 2.1 + seed) * Math.sin(y * 1.7 + seed * 1.31) * Math.cos(z * 2.3 + seed * 0.73)
  );
}

// ---------------------------------------------------------------------------
// Pine variants — each seed builds a different trunk, tier count and crown
// ---------------------------------------------------------------------------

function makePineVariant(seed) {
  const rnd = mulberry32(seed);
  const parts = [];
  const H = 8.4 + rnd() * 3.4;
  const trunkR = 0.24 + rnd() * 0.14;
  const leanX = (rnd() - 0.5) * 1.1;
  const leanZ = (rnd() - 0.5) * 1.1;
  const curve = 0.6 + rnd() * 0.8;
  const trunkH = H * (0.84 + rnd() * 0.1);

  // Trunk with a gentle S-bend and a root flare.
  const trunk = prep(new THREE.CylinderGeometry(trunkR * 0.28, trunkR, trunkH, 7, 4, true).translate(0, trunkH / 2, 0));
  {
    const pos = trunk.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const t = y / trunkH;
      const flare = 1 + (1 - smoothstep(0, 0.16, t)) * 0.45;
      const bx = leanX * t * t + Math.sin(t * curve * Math.PI) * 0.1;
      const bz = leanZ * t * t + Math.cos(t * curve * Math.PI + 0.5) * 0.08;
      pos.setXYZ(i, x * flare + bx, y, z * flare + bz);
    }
    trunk.computeVertexNormals();
  }
  paint(trunk, (x, y, z, c) => {
    const t = clamp(y / trunkH, 0, 1);
    c.setHex(0x4a3222);
    c.multiplyScalar(0.7 + 0.35 * t + 0.12 * wobble(x * 6, y * 2, z * 6, seed));
  });
  parts.push(trunk);

  const bendAt = (y) => {
    const t = clamp(y / trunkH, 0, 1);
    return [leanX * t * t, leanZ * t * t];
  };

  // Foliage: a stack of ragged, drooping bough tiers. Each tier is a cone whose
  // rim folds in and out into individual branch tips, and a few stray boughs
  // poke past the silhouette so no two tiers (or trees) share an outline.
  const tiers = 6 + Math.floor(rnd() * 3);
  const baseY = 1.45 + rnd() * 0.85;
  const topY = trunkH + 0.7 + rnd() * 0.45;
  const maxR = 2.2 + rnd() * 1.1;
  const palette = [0x1a3823, 0x1f4329, 0x254e30, 0x2c5a37, 0x34663e, 0x3e7245, 0x48804d];
  const shapeA = rnd() * 10;
  const shapeB = rnd() * 10;

  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1);
    const y = lerp(baseY, topY, Math.pow(t, 0.88));
    const r = maxR * (1 - 0.9 * Math.pow(t, 0.78)) * (0.86 + rnd() * 0.28);
    const span = (topY - baseY) / (tiers - 1);
    const h = span * (1.62 - 0.35 * t) * (0.85 + rnd() * 0.3);
    const [bx, bz] = bendAt(y);
    const seedI = seed + i * 7.31;
    // Branch pattern differs on every tier.
    const teeth = 5 + Math.floor(rnd() * 3);
    const toothPhase = rnd() * TAU;
    const droopSide = rnd() * TAU;

    const cone = prep(new THREE.ConeGeometry(r, h, 9, 2, true).translate(0, y, 0));
    const pos = cone.attributes.position;
    for (let v = 0; v < pos.count; v++) {
      let vx = pos.getX(v);
      const vy = pos.getY(v);
      let vz = pos.getZ(v);
      const a = Math.atan2(vz, vx);
      const rel = clamp((vy - (y - h / 2)) / h, 0, 1); // 0 bottom rim, 1 tip
      // Branch tips: the rim alternates long / short around the trunk.
      const teethK = 1 + 0.22 * Math.sin(a * teeth + toothPhase) + 0.11 * Math.sin(a * (teeth + 3) + shapeB - i * 0.9);
      const k = lerp(1, teethK, 1 - rel);
      vx *= k;
      vz *= k;
      let dy = 0;
      if (rel < 0.5) {
        // Boughs droop, deeper on the side that reaches for light.
        const drop = 0.55 + 0.45 * Math.sin(a - droopSide + i * 0.6);
        dy = -0.18 * r * drop * (1 - rel) + 0.035 * r * Math.sin(a * teeth + toothPhase + 1.2);
      } else {
        dy = -0.04 * r * Math.sin(a * teeth + toothPhase + 2.2);
      }
      pos.setXYZ(v, vx + bx, vy + dy, vz + bz);
    }
    cone.computeVertexNormals();
    paint(cone, (vx, vy, vz, c) => {
      const rel = clamp((vy - (y - h / 2)) / (h * 1.15), 0, 1);
      const a = Math.atan2(vz - bz, vx - bx);
      const rad = clamp(Math.hypot(vx - bx, vz - bz) / Math.max(0.001, r), 0, 1.15);
      // Inner, lower foliage sits in shade; outer bough tips catch the sun.
      const shade = 0.52 + 0.4 * rel + 0.26 * rad + 0.1 * Math.sin(a * 4 + shapeA + seedI);
      c.setHex(palette[Math.min(palette.length - 1, Math.floor((i / tiers) * (palette.length - 1) + 0.5))]);
      c.multiplyScalar(shade);
      c.b *= 0.94;
    });
    parts.push(cone);

    // Stray boughs poking past the skirt break the silhouette.
    const strays = i < tiers - 1 ? Math.floor(rnd() * 2.4) : 0;
    for (let s = 0; s < strays; s++) {
      const sa = rnd() * TAU;
      const sl = r * (0.48 + rnd() * 0.3);
      const sr = 0.24 + r * 0.085;
      const sh = Math.min(h * (0.5 + rnd() * 0.35), r * 0.62);
      const bough = prep(new THREE.ConeGeometry(sr, sh, 5, 1, true).translate(0, sh / 2, 0));
      // Tip outward and droop like a heavy, needle-laden bough.
      bough.rotateZ(-(Math.PI / 2 - 0.62 - rnd() * 0.3));
      bough.rotateY(sa);
      bough.translate(bx + Math.cos(sa) * sl, y - 0.05 * r - rnd() * 0.15, bz + Math.sin(sa) * sl);
      const tintK = 0.92 + rnd() * 0.3;
      const hex = palette[Math.min(palette.length - 1, Math.floor((i / tiers) * (palette.length - 1) + 1))];
      paint(bough, (x, yy, z, c) => c.setHex(hex).multiplyScalar(tintK));
      parts.push(bough);
    }
  }

  // A few bare stubs lower on the trunk for character.
  const stubs = Math.floor(rnd() * 3);
  for (let s = 0; s < stubs; s++) {
    const sy = 1.0 + rnd() * 1.6;
    const sa = rnd() * TAU;
    const sl = 0.45 + rnd() * 0.4;
    const [bx, bz] = bendAt(sy);
    const stub = cylinderBetween(bx, sy, bz, bx + Math.cos(sa) * sl, sy + 0.25 + rnd() * 0.2, bz + Math.sin(sa) * sl, 0.07, 0.025, 4);
    paint(stub, (x, y, z, c) => c.setHex(0x3f2b1d));
    parts.push(stub);
  }

  return merge(parts);
}

// ---------------------------------------------------------------------------
// Broadleaf variants — organic trunk, branches and a lumpy multi-blob crown
// ---------------------------------------------------------------------------

function makeBroadleafVariant(seed) {
  const rnd = mulberry32(seed);
  const parts = [];
  const H = 6.6 + rnd() * 2.8;
  const trunkH = 2.9 + rnd() * 0.9;
  const trunkR = 0.3 + rnd() * 0.14;
  const bendX = (rnd() - 0.5) * 1.5;
  const bendZ = (rnd() - 0.5) * 1.5;
  const crownH = H - trunkH;
  const crownR = 1.85 + rnd() * 0.8;
  const crownX = bendX * 1.05;
  const crownZ = bendZ * 1.05;
  const crownY = trunkH + crownH * 0.4;
  const shape = rnd() * 10;

  const bendAt = (t) => [bendX * Math.pow(t, 1.6) + Math.sin(t * 3 + shape) * 0.07, bendZ * Math.pow(t, 1.6)];

  // Trunk.
  const trunk = prep(new THREE.CylinderGeometry(trunkR * 0.5, trunkR, trunkH, 8, 4, true).translate(0, trunkH / 2, 0));
  {
    const pos = trunk.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const t = clamp(y / trunkH, 0, 1);
      const flare = 1 + (1 - smoothstep(0, 0.2, t)) * 0.6;
      const [bx, bz] = bendAt(t);
      pos.setXYZ(i, x * flare + bx, y, z * flare + bz);
    }
    trunk.computeVertexNormals();
  }
  paint(trunk, (x, y, z, c) => {
    const t = clamp(y / trunkH, 0, 1);
    c.setHex(0x5a4130);
    c.multiplyScalar(0.66 + 0.38 * t + 0.13 * wobble(x * 7, y * 2.2, z * 7, seed));
  });
  parts.push(trunk);

  // Crown blobs.
  const blobs = [];
  const nBlobs = 5 + Math.floor(rnd() * 2);
  blobs.push({ x: crownX, y: crownY + crownH * 0.05, z: crownZ, s: crownR * 0.68, sy: 0.86, shade: 0.5 });
  for (let i = 0; i < nBlobs; i++) {
    const a = (i / nBlobs) * TAU + rnd() * 0.8 + shape;
    const el = (rnd() - 0.3) * 1.35;
    const rr = crownR * (0.5 + rnd() * 0.48);
    const s = crownR * (0.4 + rnd() * 0.22);
    blobs.push({
      x: crownX + Math.cos(a) * Math.cos(el) * rr,
      y: crownY + Math.sin(el) * crownH * 0.4,
      z: crownZ + Math.sin(a) * Math.cos(el) * rr,
      s,
      sy: 0.7 + rnd() * 0.28,
      shade: rnd(),
    });
  }

  const leafPalette = [0x2f5a28, 0x36652c, 0x2b5325, 0x407132, 0x487a37, 0x35622a];
  const leafDark = new THREE.Color(0x1f3d1c);
  const upAxis = new THREE.Vector3(0, 1, 0);
  const nrm = new THREE.Vector3();
  for (let b = 0; b < blobs.length; b++) {
    const bl = blobs[b];
    // The three biggest masses get rounder geometry; smaller ones stay light.
    const detail = b < 3 ? 1 : 0;
    const ico = prep(new THREE.IcosahedronGeometry(1, detail));
    const pos = ico.attributes.position;
    const bseed = seed + b * 3.17;
    const lumpAt = (nx, ny, nz) =>
      1 + 0.19 * wobble(nx * 2.4, ny * 2.2, nz * 2.4, bseed) + 0.07 * Math.sin(ny * 5 + bseed);
    for (let v = 0; v < pos.count; v++) {
      const nx = pos.getX(v), ny = pos.getY(v), nz = pos.getZ(v);
      // Lumpy silhouette, continuous over the sphere so faces stay joined.
      const lump = lumpAt(nx, ny, nz);
      pos.setXYZ(v, nx * bl.s * lump + bl.x, ny * bl.s * bl.sy * lump + bl.y, nz * bl.s * lump + bl.z);
    }
    ico.computeVertexNormals();
    paint(ico, (vx, vy, vz, c) => {
      const rel = clamp((vy - (bl.y - bl.s * bl.sy)) / (2 * bl.s * bl.sy), 0, 1);
      const shade = 0.55 + 0.52 * rel + 0.09 * wobble(vx * 3.3, vy * 3.1, vz * 3.3, bseed);
      c.setHex(leafPalette[Math.floor(clamp(rel * 0.6 + bl.shade * 0.5, 0, 0.999) * leafPalette.length)]);
      c.lerp(leafDark, (1 - rel) * 0.32);
      c.multiplyScalar(shade);
    });
    parts.push(ico);

    // Leaf sprays: pointed tufts sitting on the surface that feather the
    // silhouette so the crown reads as foliage rather than spheres.
    const tufts = detail === 1 ? 7 : 4;
    for (let k = 0; k < tufts; k++) {
      const az = rnd() * TAU;
      const el = (rnd() - 0.25) * 2.2;
      const ce = Math.cos(el);
      const nx = Math.cos(az) * ce;
      const ny = Math.sin(el);
      const nz = Math.sin(az) * ce;
      const lump = lumpAt(nx, ny, nz);
      const size = bl.s * (0.22 + rnd() * 0.2);
      const tuft = prep(new THREE.ConeGeometry(size * 0.62, size * 1.9, 4, 1, true));
      tuft.translate(0, size * 0.95, 0);
      nrm.set(nx, ny * 0.8 + 0.28, nz).normalize();
      tuft.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(upAxis, nrm));
      tuft.translate(
        bl.x + nx * bl.s * lump * 0.9,
        bl.y + ny * bl.s * bl.sy * lump * 0.9,
        bl.z + nz * bl.s * lump * 0.9,
      );
      const tintK = 0.82 + rnd() * 0.36;
      const hex = leafPalette[Math.floor(clamp(0.3 + ny * 0.35 + rnd() * 0.32, 0, 0.999) * leafPalette.length)];
      paint(tuft, (vx, vy, vz, c) => {
        const rel = clamp((vy - (bl.y - bl.s)) / (2.4 * bl.s), 0, 1);
        c.setHex(hex).multiplyScalar(tintK * (0.72 + 0.5 * rel));
      });
      parts.push(tuft);
    }
  }

  // Branch reaching from the upper trunk into two or three of the lower blobs.
  const branchCount = 2 + Math.floor(rnd() * 2);
  const candidates = blobs.slice(1).sort((a, b) => a.y - b.y);
  for (let i = 0; i < branchCount; i++) {
    const target = candidates[i % candidates.length];
    const t = clamp(0.72 + i * 0.08, 0, 0.96);
    const [bx, bz] = bendAt(t);
    const sy = trunkH * t;
    const br = cylinderBetween(bx, sy, bz, target.x * 0.82, target.y - target.s * 0.2, target.z * 0.82, trunkR * 0.36, trunkR * 0.13, 5);
    paint(br, (x, y, z, c) => {
      c.setHex(0x513a29);
      c.multiplyScalar(0.75 + 0.3 * clamp(y / trunkH, 0, 1));
    });
    parts.push(br);
  }

  return merge(parts);
}

// ---------------------------------------------------------------------------
// Understory variants (ferns, grass, flowers, rocks, mushrooms)
// ---------------------------------------------------------------------------

function makeFernVariant(seed) {
  const rnd = mulberry32(seed);
  const parts = [];
  const fronds = 7 + Math.floor(rnd() * 3);
  for (let f = 0; f < fronds; f++) {
    const len = 0.74 + rnd() * 0.4;
    const lift = 0.18 + rnd() * 0.16;
    const arch = 0.55 + rnd() * 0.4;
    // A curved rachis with pinnae (leaflets) whose width pinches between pairs:
    // wide -> narrow -> wide -> narrow reads as a serrated fern frond.
    const spine = [];
    const steps = 9;
    for (let i = 0; i < steps; i++) {
      const v = i / (steps - 1);
      const z = len * v;
      const y = 0.03 + lift * Math.sin(v * Math.PI * 0.9) * (1 + 0.3 * arch) - (v > 0.7 ? (v - 0.7) * 0.9 * len * 0.35 : 0);
      const taper = Math.sin(Math.pow(v, 0.62) * Math.PI);
      const serr = v < 0.92 ? (i % 2 === 0 ? 1 : 0.48) : 0;
      const w = 0.012 + 0.17 * taper * serr;
      spine.push([0, Math.max(0.02, y), z, w]);
    }
    const g = makeStrip(spine, 'x');
    paint(g, (x, y, z, c) => {
      const v = clamp(z / len, 0, 1);
      // Midrib darker, leaflet margins brighter and a touch yellower.
      const edge = clamp(Math.abs(x) / 0.12, 0, 1);
      c.setHSL(0.275 - 0.04 * v - 0.018 * edge + (f % 3 - 1) * 0.008, 0.52 - 0.08 * edge, lerp(0.1, 0.24, v) + 0.09 * edge * v);
    });
    g.rotateX(-(0.16 + rnd() * 0.26));
    g.rotateY((f / fronds) * TAU + rnd() * 0.35);
    parts.push(g);
  }
  return merge(parts);
}

function makeGrassVariant(seed) {
  const rnd = mulberry32(seed);
  const parts = [];
  const blades = 8 + Math.floor(rnd() * 4);
  for (let b = 0; b < blades; b++) {
    const h = 0.3 + rnd() * 0.38;
    const lean = 0.12 + rnd() * 0.3;
    const curve = 0.7 + rnd() * 0.7;
    const w0 = 0.026 + rnd() * 0.014;
    const spine = [
      [0, 0, 0, w0],
      [lean * 0.12, h * 0.35, 0, w0 * 0.86],
      [lean * 0.42, h * 0.68, 0, w0 * 0.6],
      [lean * (0.7 + curve * 0.3), h * 0.9, 0, w0 * 0.3],
      [lean * (1.0 + curve * 0.5), h, 0, 0.0],
    ];
    const g = makeStrip(spine, 'z');
    const hue = 0.235 + rnd() * 0.045;
    paint(g, (x, y, z, c) => {
      const v = clamp(y / h, 0, 1);
      // Dark at the base, sun-bleached toward the tip.
      c.setHSL(hue + 0.03 * v, 0.5 - 0.08 * v, lerp(0.09, 0.34, v));
    });
    g.rotateY(rnd() * TAU);
    g.translate((rnd() - 0.5) * 0.24, 0, (rnd() - 0.5) * 0.24);
    parts.push(g);
  }
  return merge(parts);
}

function makeFlowerVariant(seed) {
  const rnd = mulberry32(seed);
  const parts = [];
  const stems = 2 + Math.floor(rnd() * 2);
  for (let s = 0; s < stems; s++) {
    const h = 0.34 + rnd() * 0.24;
    const ox = (rnd() - 0.5) * 0.24;
    const oz = (rnd() - 0.5) * 0.24;
    const bendX = (rnd() - 0.5) * 0.1;
    const stem = prep(new THREE.CylinderGeometry(0.01, 0.017, h, 4, 2, true).translate(ox, h / 2, oz));
    {
      const sp = stem.attributes.position;
      for (let v = 0; v < sp.count; v++) {
        const t = sp.getY(v) / h;
        sp.setX(v, sp.getX(v) + bendX * t * t);
      }
      stem.computeVertexNormals();
    }
    paint(stem, (x, y, z, c) => c.setHex(0x3c6628).multiplyScalar(0.75 + 0.5 * (y / h)));
    parts.push(stem);

    // A basal leaf or two.
    const leafN = 1 + Math.floor(rnd() * 2);
    for (let l = 0; l < leafN; l++) {
      const ly = 0.08 + rnd() * 0.1;
      const ll = 0.1 + rnd() * 0.06;
      const leaf = makeStrip(
        [[0, 0, 0, 0.012], [0, 0.02, ll * 0.4, 0.03], [0, 0.025, ll * 0.75, 0.022], [0, 0.0, ll, 0.0]],
        'x',
      );
      paint(leaf, (x, y, z, c) => c.setHSL(0.29, 0.45, 0.2 + 0.08 * clamp(z / ll, 0, 1)));
      leaf.rotateY(rnd() * TAU);
      leaf.rotateX(-0.5 - rnd() * 0.4);
      leaf.translate(ox + bendX * (ly / h) * (ly / h), ly, oz);
      parts.push(leaf);
    }

    // Petals: tapered, cupped strips radiating from the centre.
    const petals = 5 + Math.floor(rnd() * 2);
    const pr = 0.085 + rnd() * 0.035;
    const twist = rnd() * TAU;
    for (let i = 0; i < petals; i++) {
      const petal = makeStrip(
        [
          [0, 0, 0.008, 0.012],
          [0, 0.016, pr * 0.38, 0.036],
          [0, 0.03, pr * 0.74, 0.034],
          [0, 0.034, pr * 0.93, 0.02],
          [0, 0.03, pr, 0.0],
        ],
        'x',
      );
      // Curl the petal edges upward into a shallow cup.
      {
        const pp = petal.attributes.position;
        for (let v = 0; v < pp.count; v++) {
          const px = pp.getX(v);
          const pz = pp.getZ(v);
          pp.setY(v, pp.getY(v) + Math.abs(px) * 0.35 + (pz / pr) * 0.02);
        }
        petal.computeVertexNormals();
      }
      // Lay the petal out horizontally (it currently points up).
      petal.rotateX(-(1.25 + rnd() * 0.2));
      petal.rotateY((i / petals) * TAU + twist);
      petal.translate(ox + bendX, h + 0.01, oz);
      const pTint = 0.82 + rnd() * 0.18;
      paint(petal, (x, y, z, c) => c.setRGB(pTint, pTint, pTint));
      parts.push(petal);
    }

    // Raised golden centre with a ring of stamens.
    const centre = prep(new THREE.OctahedronGeometry(0.032, 0).scale(1, 0.7, 1));
    centre.translate(ox + bendX, h + 0.035, oz);
    paint(centre, (x, y, z, c) => c.setHex(0xffc63a).multiplyScalar(0.85 + 0.35 * (y - h)));
    parts.push(centre);
    const stamens = 5;
    for (let i = 0; i < stamens; i++) {
      const a = (i / stamens) * TAU + twist;
      const st = prep(new THREE.CylinderGeometry(0.005, 0.006, 0.045, 3, 1, true).translate(0, 0.022, 0));
      st.translate(Math.cos(a) * 0.022, h + 0.035, Math.sin(a) * 0.022);
      paint(st, (x, y, z, c) => c.setHex(0xffe27a));
      parts.push(st);
    }
  }
  return merge(parts);
}

function makeRockVariant(seed) {
  const rnd = mulberry32(seed);
  const chunks = 2 + Math.floor(rnd() * 2);
  const parts = [];
  for (let i = 0; i < chunks; i++) {
    const sx = (i === 0 ? 1.15 : 0.5 + rnd() * 0.3) * (0.9 + rnd() * 0.25);
    const sy = (i === 0 ? 0.72 : 0.4 + rnd() * 0.15) * (0.85 + rnd() * 0.3);
    const sz = sx * (0.75 + rnd() * 0.3);
    const ox = i === 0 ? 0 : (rnd() - 0.5) * 1.3;
    const oz = i === 0 ? 0 : (rnd() - 0.5) * 1.0;
    const oy = i === 0 ? 0.25 : 0.1;
    // Rounded-faceted boulder: subdivided dodecahedron with strata noise and a
    // flattened burial base, so chunks read as weathered stone rather than gems.
    const g = prep(new THREE.DodecahedronGeometry(1, 1));
    const pos = g.attributes.position;
    for (let v = 0; v < pos.count; v++) {
      const nx = pos.getX(v), ny = pos.getY(v), nz = pos.getZ(v);
      const strata = Math.sin(ny * 7.5 + nx * 2.2 + seed) * 0.035 + Math.sin(nz * 5.1 - ny * 3.3 + seed * 0.7) * 0.03;
      let k = 1 + 0.15 * wobble(nx * 1.7, ny * 1.9, nz * 1.7, seed + i * 2.3) + strata;
      if (ny < -0.35) k *= 1 - (-0.35 - ny) * 0.5;
      pos.setXYZ(v, nx * sx * k + ox, ny * sy * k + oy, nz * sz * k + oz);
    }
    g.computeVertexNormals();
    paint(g, (vx, vy, vz, c) => {
      const moss = smoothstep(0.3, 0.85, vy - oy + 0.1) * 0.72;
      c.setHex(0x77756e).multiplyScalar(0.72 + 0.35 * clamp((vy - oy + sy) / (2 * sy), 0, 1) + 0.08 * wobble(vx * 2, vy * 2, vz * 2, seed));
      c.lerp(MOSS, moss * (i === 0 ? 1 : 0.55));
    });
    parts.push(g);
  }
  return merge(parts);
}

function makeMushroomVariant(seed) {
  const rnd = mulberry32(seed);
  const parts = [];
  const n = 1 + Math.floor(rnd() * 3);
  for (let i = 0; i < n; i++) {
    const s = i === 0 ? 1 : 0.5 + rnd() * 0.35;
    const ox = i === 0 ? 0 : (rnd() - 0.5) * 0.42;
    const oz = i === 0 ? 0 : (rnd() - 0.5) * 0.42;
    const stemH = (0.4 + rnd() * 0.16) * s;
    const stem = prep(new THREE.CylinderGeometry(0.065 * s, 0.1 * s, stemH, 6, 1, true).translate(ox, stemH / 2, oz));
    paint(stem, (x, y, z, c) => c.setHex(0xe6d9bd).multiplyScalar(0.78 + 0.3 * clamp(y / stemH, 0, 1)));
    parts.push(stem);
    const cap = prep(new THREE.SphereGeometry(0.26 * s, 10, 6, 0, TAU, 0, Math.PI / 2));
    cap.scale(1, 0.72, 1);
    cap.translate(ox, stemH, oz);
    // Pale gills under the cap.
    const gills = prep(new THREE.CircleGeometry(0.25 * s, 10));
    gills.rotateX(Math.PI / 2);
    gills.translate(ox, stemH - 0.004, oz);
    paint(gills, (x, y, z, c) => c.setHex(0xd9c9a8).multiplyScalar(0.7));
    parts.push(gills);
    paint(cap, (x, y, z, c) => {
      c.setHex(0xc4462b).multiplyScalar(0.76 + 0.45 * clamp((y - stemH) / (0.19 * s), 0, 1));
    });
    parts.push(cap);
  }
  return merge(parts);
}

const MOSS = new THREE.Color(0x4c6b34);

// ---------------------------------------------------------------------------
// Wind + trample material
// ---------------------------------------------------------------------------

function windMaterial(params, cfg) {
  const { minY, maxY, strength, flutter = 0.03, bend = 0, trample = 0, trampleRadius = 1.4 } = cfg;
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, ...params });
  const f = (n) => n.toFixed(4);

  mat.onBeforeCompile = (shader) => {
    for (const key of Object.keys(windUniforms)) shader.uniforms[key] = windUniforms[key];
    const trampleGLSL =
      trample > 0
        ? /* glsl */ `
      {
        vec2 ewToP = ewOrigin.xz - uPlayerPos.xz;
        float ewPL = length( ewToP );
        float ewPush = 1.0 - smoothstep( 0.1, ${f(trampleRadius)}, ewPL );
        ewPush *= ewPush;
        vec2 ewAway = ewPL > 0.001 ? ewToP / ewPL : vec2( 0.0 );
        float ewJiggle = 0.86 + 0.28 * sin( uTime * 7.5 + ewOrigin.x * 2.3 + ewOrigin.z * 1.9 );
        transformed.xz += ewAway * ewPush * ewH * ${f(trample)} * ewJiggle;
        transformed.y *= 1.0 - ewPush * ewH * ${f(Math.min(0.85, trample * 1.15))};
      }`
        : '';

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${WIND_GLSL}`)
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 ewOrigin = vec3( instanceMatrix[ 3 ][ 0 ], instanceMatrix[ 3 ][ 1 ], instanceMatrix[ 3 ][ 2 ] );
        #else
          vec3 ewOrigin = vec3( 0.0 );
        #endif
        float ewH = smoothstep( ${f(minY)}, ${f(maxY)}, transformed.y );
        vec2 ewP = ewOrigin.xz + transformed.xz * 0.12;
        float ewW = ewWind( ewP );
        float ewAlong = dot( ewOrigin.xz, uWindDir );
        float ewSway = sin( uTime * 1.5 - ewAlong * 0.22 + ewOrigin.x * 0.06 ) * 0.55
                     + sin( uTime * 2.9 + ewOrigin.z * 0.31 + 1.3 ) * 0.25
                     + sin( uTime * 0.7 - ewAlong * 0.09 ) * 0.3;
        vec3 ewPush = vec3( uWindDir.x, 0.0, uWindDir.y ) * ( ewW * ( 0.95 + 0.5 * ewSway ) + ewW * ewW * 0.55 );
        ewPush.xz += vec2( -uWindDir.y, uWindDir.x ) * ewW * 0.28 * sin( uTime * 1.9 - ewAlong * 0.3 + 2.1 );
        transformed += ewPush * ewH * ${f(strength)};
        float ewFlut = sin( uTime * 6.4 + ewAlong * 1.1 + position.y * 4.2 + ewOrigin.x * 0.7 + ewOrigin.z * 0.4 );
        transformed.xz += vec2( uWindDir.y, -uWindDir.x ) * ewFlut * ewH * ${f(flutter)} * ( 0.22 + ewW );
        transformed.y -= ( ewW * 0.5 + ewW * ewW * 0.12 ) * ewH * ${f(bend)};
        ${trampleGLSL}
        `,
      );
  };
  mat.customProgramCacheKey = () =>
    `ew-wind|${minY}|${maxY}|${strength}|${flutter}|${bend}|${trample}|${trampleRadius}`;
  return mat;
}

// ---------------------------------------------------------------------------
// Scatter helpers
// ---------------------------------------------------------------------------

const cellKey = (cx, cz) => (cx * 73856093) ^ (cz * 19349663);

function scatter(rnd, count, sample, { minDist = 1, tries = 24, accept = null } = {}) {
  const grid = new Map();
  const cell = Math.max(minDist, 0.2);
  const out = [];
  for (let i = 0; i < count; i++) {
    for (let t = 0; t < tries; t++) {
      const p = sample(rnd);
      if (!p || (accept && !accept(p))) continue;
      const cx = Math.floor(p.x / cell);
      const cz = Math.floor(p.z / cell);
      let ok = true;
      for (let ox = -1; ox <= 1 && ok; ox++) {
        for (let oz = -1; oz <= 1 && ok; oz++) {
          const arr = grid.get(cellKey(cx + ox, cz + oz));
          if (!arr) continue;
          for (const q of arr) {
            const dx = q.x - p.x;
            const dz = q.z - p.z;
            if (dx * dx + dz * dz < minDist * minDist) {
              ok = false;
              break;
            }
          }
        }
      }
      if (!ok) continue;
      const k = cellKey(cx, cz);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(p);
      out.push(p);
      break;
    }
  }
  return out;
}

function shuffle(arr, rnd) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function buildInstanced(geo, mat, items, opts = {}) {
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, items.length));
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    dummy.position.set(it.x, it.y, it.z);
    dummy.rotation.set(it.rx || 0, it.rot || 0, it.rz || 0);
    dummy.scale.set(it.sx ?? it.s ?? 1, it.sy ?? it.s ?? 1, it.sz ?? it.s ?? 1);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    const tint = it.tint;
    color.setRGB(tint ? tint[0] : 1, tint ? tint[1] : 1, tint ? tint[2] : 1);
    mesh.setColorAt(i, color);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.count = items.length;
  mesh.castShadow = !!opts.castShadow;
  mesh.receiveShadow = !!opts.receiveShadow;
  mesh.computeBoundingSphere();
  return mesh;
}

// ---------------------------------------------------------------------------
// Quality presets
// ---------------------------------------------------------------------------

export const QUALITY_COUNTS = {
  low: { pines: 320, broadleaf: 86, ferns: 560, grass: 1000, flowers: 130, rocks: 32, mushrooms: 22, planted: 12 },
  medium: { pines: 700, broadleaf: 190, ferns: 1150, grass: 2000, flowers: 280, rocks: 50, mushrooms: 40, planted: 24 },
  high: { pines: 1050, broadleaf: 300, ferns: 1700, grass: 3100, flowers: 430, rocks: 72, mushrooms: 58, planted: MAX_PLANTED },
};

// Split items round-robin across geometry variants. When `sorted` is true the
// list is ordered nearest-first, so truncating to the first N items keeps the
// closest ones for every variant.
function toVariants(items, V, sorted) {
  const out = Array.from({ length: V }, () => []);
  for (let i = 0; i < items.length; i++) out[i % V].push(items[i]);
  return { arrays: out, sorted };
}

function buildVariantLayer(group, geos, mat, pack, opts) {
  const { arrays, sorted } = pack;
  const V = arrays.length;
  const meshes = arrays.map((items, v) => {
    const mesh = buildInstanced(geos[v], mat, items, opts);
    group.add(mesh);
    return mesh;
  });
  const total = arrays.reduce((a, b) => a + b.length, 0);
  return {
    meshes,
    items: arrays,
    total,
    setCount(n) {
      const q = clamp(Math.floor(n), 0, total);
      for (let v = 0; v < V; v++) {
        let count;
        if (sorted) count = q <= v ? 0 : Math.floor((q - 1 - v) / V) + 1;
        else count = Math.floor(q / V) + (v < q % V ? 1 : 0);
        meshes[v].count = Math.min(count, arrays[v].length);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Forest assembly
// ---------------------------------------------------------------------------

export function createForest(scene) {
  const rnd = mulberry32(20261220);
  const group = new THREE.Group();
  group.name = 'forest';
  scene.add(group);

  // --- materials ---
  const pineMat = windMaterial({}, { minY: 1.3, maxY: 7.5, strength: 0.2, flutter: 0.03, bend: 0.05 });
  const broadleafMat = windMaterial({}, { minY: 2.6, maxY: 6.4, strength: 0.2, flutter: 0.055, bend: 0.06 });
  const fernMat = windMaterial({ side: THREE.DoubleSide }, { minY: 0.06, maxY: 0.5, strength: 0.34, flutter: 0.045, bend: 0.1, trample: 0.66, trampleRadius: 1.6 });
  const grassMat = windMaterial({ side: THREE.DoubleSide }, { minY: 0.03, maxY: 0.52, strength: 0.4, flutter: 0.04, bend: 0.12, trample: 0.66, trampleRadius: 1.35 });
  const flowerMat = windMaterial({ side: THREE.DoubleSide }, { minY: 0.1, maxY: 0.42, strength: 0.46, flutter: 0.025, bend: 0.08, trample: 0.52, trampleRadius: 1.15 });
  const rockMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const mushroomMat = new THREE.MeshLambertMaterial({ vertexColors: true });

  // --- geometries: every variant is a distinct model ---
  const geos = {
    pines: Array.from({ length: PINE_VARIANTS }, (_, v) => makePineVariant(101 + v * 977)),
    broadleaf: Array.from({ length: BROAD_VARIANTS }, (_, v) => makeBroadleafVariant(211 + v * 613)),
    ferns: Array.from({ length: SMALL_VARIANTS }, (_, v) => makeFernVariant(307 + v * 41)),
    grass: Array.from({ length: SMALL_VARIANTS }, (_, v) => makeGrassVariant(401 + v * 57)),
    flowers: Array.from({ length: SMALL_VARIANTS }, (_, v) => makeFlowerVariant(503 + v * 23)),
    rocks: Array.from({ length: SMALL_VARIANTS }, (_, v) => makeRockVariant(601 + v * 67)),
    mushrooms: Array.from({ length: SMALL_VARIANTS }, (_, v) => makeMushroomVariant(701 + v * 31)),
  };

  // --- tree occupancy + collision grid ---
  const treeGrid = new Map();
  const treeCell = 2.4;
  const registerTree = (x, z, r, collide) => {
    const k = cellKey(Math.floor(x / treeCell), Math.floor(z / treeCell));
    if (!treeGrid.has(k)) treeGrid.set(k, []);
    treeGrid.get(k).push({ x, z, r, collide });
  };
  const nearTree = (x, z, dist) => {
    const cx = Math.floor(x / treeCell);
    const cz = Math.floor(z / treeCell);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const arr = treeGrid.get(cellKey(cx + ox, cz + oz));
        if (!arr) continue;
        for (const t of arr) {
          const dx = t.x - x;
          const dz = t.z - z;
          const rr = dist + t.r;
          if (dx * dx + dz * dz < rr * rr) return true;
        }
      }
    }
    return false;
  };

  /** Push a walker circle (x, z, radius) out of every tree trunk. */
  function resolveCollision(x, z, radius) {
    let px = x;
    let pz = z;
    for (let iter = 0; iter < 2; iter++) {
      const cx = Math.floor(px / treeCell);
      const cz = Math.floor(pz / treeCell);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const arr = treeGrid.get(cellKey(cx + ox, cz + oz));
          if (!arr) continue;
          for (const t of arr) {
            const dx = px - t.x;
            const dz = pz - t.z;
            const d = Math.hypot(dx, dz);
            const min = t.collide + radius;
            if (d < min) {
              if (d > 1e-4) {
                const push = min - d;
                px += (dx / d) * push;
                pz += (dz / d) * push;
              } else {
                px += min;
              }
            }
          }
        }
      }
    }
    return { x: px, z: pz };
  }

  const ringSample = (minR, maxR, pow = 1) => (r) => {
    const a = r() * TAU;
    const rad = minR + (maxR - minR) * Math.pow(r(), pow);
    return { x: Math.cos(a) * rad, z: Math.sin(a) * rad, rad, a };
  };
  const byRadius = (a, b) => a.x * a.x + a.z * a.z - (b.x * b.x + b.z * b.z);

  // --- pines ---
  const pineItems = scatter(rnd, QUALITY_COUNTS.high.pines + 140, ringSample(FOREST_INNER - 0.5, FOREST_OUTER, 0.85), {
    minDist: 1.8,
    tries: 26,
    accept: (p) => terrainSlope(p.x, p.z) < 1.2,
  }).map((p) => {
    const s = 0.72 + rnd() * 0.52;
    const warm = rnd() < 0.07;
    registerTree(p.x, p.z, 0.5 * s, 0.4 * s);
    return {
      x: p.x,
      y: terrainHeight(p.x, p.z) - 0.14,
      z: p.z,
      rot: rnd() * TAU,
      rx: (rnd() - 0.5) * 0.06,
      rz: (rnd() - 0.5) * 0.06,
      sx: s * (0.9 + rnd() * 0.22),
      sy: s * (0.9 + rnd() * 0.3),
      sz: s * (0.9 + rnd() * 0.22),
      tint: warm ? [1.3, 1.07, 0.68] : [0.82 + rnd() * 0.28, 0.86 + rnd() * 0.26, 0.8 + rnd() * 0.22],
    };
  });
  shuffle(pineItems, rnd);

  // --- broadleaf trees, closer to the glade for variety ---
  const broadleafItems = scatter(rnd, QUALITY_COUNTS.high.broadleaf + 70, ringSample(FOREST_INNER + 1, FOREST_OUTER - 12, 1.15), {
    minDist: 2.9,
    tries: 26,
    accept: (p) => terrainSlope(p.x, p.z) < 0.95,
  }).map((p) => {
    const s = 0.8 + rnd() * 0.5;
    const autumn = rnd() < 0.1;
    registerTree(p.x, p.z, 0.55 * s, 0.46 * s);
    return {
      x: p.x,
      y: terrainHeight(p.x, p.z) - 0.14,
      z: p.z,
      rot: rnd() * TAU,
      rx: (rnd() - 0.5) * 0.06,
      rz: (rnd() - 0.5) * 0.06,
      sx: s * (0.9 + rnd() * 0.22),
      sy: s * (0.92 + rnd() * 0.24),
      sz: s * (0.9 + rnd() * 0.22),
      tint: autumn ? [1.42, 1.02, 0.56] : [0.84 + rnd() * 0.28, 0.88 + rnd() * 0.24, 0.78 + rnd() * 0.22],
    };
  });
  shuffle(broadleafItems, rnd);

  // --- ferns ---
  const fernItems = scatter(rnd, QUALITY_COUNTS.high.ferns + 160, ringSample(4.5, 56, 0.9), {
    minDist: 0.55,
    tries: 16,
    accept: (p) => (p.rad < CLEARING_RADIUS - 2 ? rnd() < 0.24 : rnd() < 0.88),
  }).map((p) => {
    const s = 0.7 + rnd() * 0.6;
    return {
      x: p.x,
      y: terrainHeight(p.x, p.z) - 0.03,
      z: p.z,
      rot: rnd() * TAU,
      s,
      tint: [0.82 + rnd() * 0.3, 0.9 + rnd() * 0.25, 0.7 + rnd() * 0.3],
    };
  });
  fernItems.sort(byRadius);

  // --- grass tufts ---
  const grassItems = scatter(rnd, QUALITY_COUNTS.high.grass + 220, ringSample(0.3, 46, 0.8), {
    minDist: 0.24,
    tries: 12,
    accept: (p) => !nearTree(p.x, p.z, 0.3),
  }).map((p) => {
    const s = 0.72 + rnd() * 0.5;
    const dry = rnd() < 0.16;
    return {
      x: p.x,
      y: terrainHeight(p.x, p.z) - 0.02,
      z: p.z,
      rot: rnd() * TAU,
      s,
      tint: dry ? [1.3, 1.16, 0.72] : [0.82 + rnd() * 0.28, 0.9 + rnd() * 0.22, 0.72 + rnd() * 0.26],
    };
  });
  grassItems.sort(byRadius);

  // --- flowers, clustered in little patches ---
  const flowerClusters = [];
  for (let i = 0; i < 14; i++) {
    const a = rnd() * TAU;
    const r = 1.5 + rnd() * 26;
    flowerClusters.push({ x: Math.cos(a) * r, z: Math.sin(a) * r });
  }
  const flowerItems = scatter(rnd, QUALITY_COUNTS.high.flowers + 60, (r) => {
    const c = flowerClusters[Math.floor(r() * flowerClusters.length)];
    const a = r() * TAU;
    const d = Math.pow(r(), 0.7) * 2.6;
    return { x: c.x + Math.cos(a) * d, z: c.z + Math.sin(a) * d };
  }, {
    minDist: 0.2,
    tries: 10,
    accept: (p) => Math.hypot(p.x, p.z) < 32 && !nearTree(p.x, p.z, 0.35),
  }).map((p) => {
    const kind = rnd();
    const tint = kind < 0.4 ? [1.0, 0.82, 0.36] : kind < 0.72 ? [1.0, 0.55, 0.68] : [0.95, 0.92, 1.0];
    return {
      x: p.x,
      y: terrainHeight(p.x, p.z) - 0.01,
      z: p.z,
      rot: rnd() * TAU,
      s: 0.85 + rnd() * 0.6,
      tint,
    };
  });
  flowerItems.sort(byRadius);

  // --- rocks ---
  const rockItems = scatter(rnd, QUALITY_COUNTS.high.rocks + 14, ringSample(2.5, 46, 1), {
    minDist: 3.4,
    tries: 20,
    accept: (p) => {
      if (Math.hypot(p.x - 2, p.z - 13) < 4.4) return false; // keep the start camera clear
      if (p.rad < CLEARING_RADIUS && rnd() < 0.7) return false;
      return !nearTree(p.x, p.z, 0.55);
    },
  }).map((p) => {
    const s = 0.35 + Math.pow(rnd(), 1.6) * 1.25;
    return {
      x: p.x,
      y: terrainHeight(p.x, p.z) - 0.22 * s,
      z: p.z,
      rot: rnd() * TAU,
      rx: (rnd() - 0.5) * 0.2,
      rz: (rnd() - 0.5) * 0.2,
      sx: s * (0.85 + rnd() * 0.45),
      sy: s * (0.75 + rnd() * 0.4),
      sz: s * (0.85 + rnd() * 0.45),
      tint: [0.82 + rnd() * 0.28, 0.84 + rnd() * 0.24, 0.8 + rnd() * 0.2],
    };
  });

  // --- mushrooms, clustered near the tree line ---
  const mushClusters = [];
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * TAU + rnd() * 0.7;
    const r = 6.5 + rnd() * 13;
    mushClusters.push({ x: Math.cos(a) * r, z: Math.sin(a) * r });
  }
  const mushroomItems = scatter(rnd, QUALITY_COUNTS.high.mushrooms + 10, (r) => {
    const c = mushClusters[Math.floor(r() * mushClusters.length)];
    const a = r() * TAU;
    const d = Math.pow(r(), 0.8) * 1.9;
    return { x: c.x + Math.cos(a) * d, z: c.z + Math.sin(a) * d };
  }, {
    minDist: 0.3,
    tries: 10,
    accept: (p) => !nearTree(p.x, p.z, 0.15),
  }).map((p) => {
    const s = 0.75 + rnd() * 0.9;
    return {
      x: p.x,
      y: terrainHeight(p.x, p.z) - 0.02,
      z: p.z,
      rot: rnd() * TAU,
      rx: (rnd() - 0.5) * 0.25,
      rz: (rnd() - 0.5) * 0.25,
      s,
      tint: [0.9 + rnd() * 0.2, 0.9 + rnd() * 0.2, 0.9 + rnd() * 0.2],
    };
  });

  // --- instanced layers, one mesh per geometry variant ---
  const layers = {
    pines: buildVariantLayer(group, geos.pines, pineMat, toVariants(pineItems, PINE_VARIANTS, false), { castShadow: true, receiveShadow: true }),
    broadleaf: buildVariantLayer(group, geos.broadleaf, broadleafMat, toVariants(broadleafItems, BROAD_VARIANTS, false), { castShadow: true, receiveShadow: true }),
    ferns: buildVariantLayer(group, geos.ferns, fernMat, toVariants(fernItems, SMALL_VARIANTS, true), { castShadow: false, receiveShadow: true }),
    grass: buildVariantLayer(group, geos.grass, grassMat, toVariants(grassItems, SMALL_VARIANTS, true), { castShadow: false, receiveShadow: true }),
    flowers: buildVariantLayer(group, geos.flowers, flowerMat, toVariants(flowerItems, SMALL_VARIANTS, true), { castShadow: false, receiveShadow: false }),
    rocks: buildVariantLayer(group, geos.rocks, rockMat, toVariants(rockItems, SMALL_VARIANTS, false), { castShadow: true, receiveShadow: true }),
    mushrooms: buildVariantLayer(group, geos.mushrooms, mushroomMat, toVariants(mushroomItems, SMALL_VARIANTS, false), { castShadow: false, receiveShadow: true }),
  };

  // --- planted trees (interactive), one instanced mesh per species variant ---
  const planted = {
    pine: { geos: geos.pines, mat: pineMat, variants: Array.from({ length: PINE_VARIANTS }, () => ({ mesh: null, records: [], next: 0 })) },
    broadleaf: { geos: geos.broadleaf, mat: broadleafMat, variants: Array.from({ length: BROAD_VARIANTS }, () => ({ mesh: null, records: [], next: 0 })) },
  };
  for (const key of ['pine', 'broadleaf']) {
    const spec = planted[key];
    spec.variants.forEach((slot, v) => {
      const mesh = new THREE.InstancedMesh(spec.geos[v], spec.mat, MAX_PLANTED);
      mesh.count = 0;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      group.add(mesh);
      slot.mesh = mesh;
    });
  }

  let plantedBudget = MAX_PLANTED;
  let plantedTotal = 0;
  const dummy = new THREE.Object3D();

  function refreshPlantedCounts() {
    for (const key of ['pine', 'broadleaf']) {
      for (const slot of planted[key].variants) {
        let count = 0;
        for (const rec of slot.records) if (rec && rec.order < plantedBudget) count++;
        slot.mesh.count = count;
      }
    }
  }

  function setQuality(level) {
    const q = QUALITY_COUNTS[level] || QUALITY_COUNTS.medium;
    layers.pines.setCount(q.pines);
    layers.broadleaf.setCount(q.broadleaf);
    layers.ferns.setCount(q.ferns);
    layers.grass.setCount(q.grass);
    layers.flowers.setCount(q.flowers);
    layers.rocks.setCount(q.rocks);
    layers.mushrooms.setCount(q.mushrooms);
    plantedBudget = q.planted;
    refreshPlantedCounts();
  }

  /** Returns the ground point if a tree can be planted there. */
  function canPlantAt(x, z) {
    const r = Math.hypot(x, z);
    if (r > 46) return { ok: false, reason: 'too far' };
    if (nearTree(x, z, 0.85)) return { ok: false, reason: 'too close to another tree' };
    return { ok: true };
  }

  function plant(x, z, species) {
    const check = canPlantAt(x, z);
    if (!check.ok) return check;
    const key = species === 'broadleaf' ? 'broadleaf' : 'pine';
    const spec = planted[key];
    const v = Math.floor(Math.random() * spec.variants.length);
    const slot = spec.variants[v];
    const idx = slot.next % MAX_PLANTED;
    slot.next++;
    const scale = key === 'pine' ? 0.82 + Math.random() * 0.4 : 0.82 + Math.random() * 0.34;
    const rec = {
      idx,
      order: plantedTotal,
      x,
      z,
      y: terrainHeight(x, z) - 0.14,
      rot: Math.random() * TAU,
      scale,
      age: 0,
      duration: 2.0,
      done: false,
    };
    if (idx < slot.records.length) slot.records[idx] = rec;
    else slot.records.push(rec);
    dummy.position.set(x, rec.y, z);
    dummy.rotation.set(0, rec.rot, 0);
    dummy.scale.setScalar(scale * 0.06);
    dummy.updateMatrix();
    slot.mesh.setMatrixAt(idx, dummy.matrix);
    slot.mesh.instanceMatrix.needsUpdate = true;
    registerTree(x, z, 0.62 * scale, 0.46 * scale);
    plantedTotal++;
    refreshPlantedCounts();
    return { ok: true, species: key, variant: v };
  }

  function updatePlanted(dt) {
    for (const key of ['pine', 'broadleaf']) {
      const spec = planted[key];
      for (const slot of spec.variants) {
        let dirty = false;
        let visible = 0;
        for (let i = 0; i < slot.records.length; i++) {
          const rec = slot.records[i];
          if (!rec) continue;
          if (rec.order >= plantedBudget) continue;
          visible++;
          if (rec.done) continue;
          rec.age += dt;
          const t = clamp(rec.age / rec.duration, 0, 1);
          // easeOutBack gives a small overshoot as the sapling pops up.
          const c1 = 1.70158;
          const c3 = c1 + 1;
          const e = 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
          const s = rec.scale * (0.06 + 0.94 * e);
          dummy.position.set(rec.x, rec.y, rec.z);
          dummy.rotation.set(0, rec.rot, 0);
          dummy.scale.set(s, s * (0.9 + 0.1 * Math.min(1, t * 2)), s);
          dummy.updateMatrix();
          slot.mesh.setMatrixAt(rec.idx, dummy.matrix);
          dirty = true;
          if (t >= 1) rec.done = true;
        }
        if (dirty) slot.mesh.instanceMatrix.needsUpdate = true;
        // Records are appended in order, so the visible ones are a prefix.
        if (slot.mesh.count !== visible) slot.mesh.count = visible;
      }
    }
  }

  setQuality('medium');

  return {
    group,
    layers,
    geos,
    materials: { pineMat, broadleafMat, fernMat, grassMat, flowerMat, rockMat, mushroomMat },
    variantCounts: { pines: PINE_VARIANTS, broadleaf: BROAD_VARIANTS, small: SMALL_VARIANTS },
    setQuality,
    updatePlanted,
    plant,
    canPlantAt,
    resolveCollision,
    nearTree,
    maxPlanted: MAX_PLANTED,
    get plantedTotal() {
      return plantedTotal;
    },
  };
}
