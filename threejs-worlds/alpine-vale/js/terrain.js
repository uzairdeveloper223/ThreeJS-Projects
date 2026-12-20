// Alpine Vale terrain: a tarn cupped in a valley bowl, a north cliff with a
// stream notch and waterfall spout, a mountain ring (opening to the south where
// the outflow river leaves) and gently shelving lake bed.
import { fbm2, noise2, smoothstep, clamp, lerp } from './util.js';

export const TERRAIN_SIZE = 320; // extent of the terrain mesh
export const LAKE_LEVEL = 0;
export const LAKE = { x: 0, z: -4, rx: 31, rz: 24 };
// World rectangle covered by the GPU water simulation (lake + plunge pool + shore).
export const WATER_RECT = { x0: -42, x1: 42, z0: -46, z1: 36 };
export const FALLS = { x: 3, lipZ: -31.5, poolZ: -26.6, width: 4.6 };
export const SNOW_LINE = 27; // metres above sea level where snow starts

// The tarn's outlet: a rock lip at the southern shore that the river spills
// over. `crest` is the lip height relative to the lake surface, the notch is
// the gap in the simulated sill the lake drains through.
export const OUTFLOW = { mouthZ: 21.2, endZ: 118, crest: -0.42, sill: 0.6, notchHalf: 2.4 };

/** Centreline of the upper stream on the plateau (z from the lip going north). */
export function upperStreamX(z) {
  const d = Math.max(0, FALLS.lipZ - z);
  return (
    FALLS.x +
    6.5 * Math.sin(d * 0.05) * smoothstep(0, 22, d) +
    7.5 * Math.sin(d * 0.021 + 1.0) * smoothstep(14, 60, d)
  );
}

/** Centreline of the outflow river leaving the lake to the south (z > 18). */
export function outflowStreamX(z) {
  const d = Math.max(0, z - 18);
  return (
    1.5 +
    8.5 * Math.sin(d * 0.035) * smoothstep(0, 16, d) +
    6.5 * Math.sin(d * 0.013 + 0.6) * smoothstep(22, 66, d)
  );
}

/** Height of the ground at world x/z (metres, lake surface = 0). */
export function terrainHeight(x, z) {
  const dx = x - LAKE.x;
  const dz = z - LAKE.z;
  const e = Math.hypot(dx / LAKE.rx, dz / LAKE.rz);

  // ---- valley floor around the tarn --------------------------------------
  let h =
    0.62 +
    2.4 * (fbm2(x * 0.028 + 4.2, z * 0.028 - 8.1, 3) - 0.5) +
    0.6 * (noise2(x * 0.11 + 1.3, z * 0.11 - 2.2) - 0.5);
  h += 0.011 * Math.max(0, z - 12);

  // ---- lake basin (gentle beach shelf, then a deeper bowl) ----------------
  const t = clamp(1 - (e - 0.12) / (1.06 - 0.12), 0, 1);
  const shelf = smoothstep(0, 0.2, t);
  const depth = (0.22 * t + 0.78 * Math.pow(t, 1.4)) * shelf;
  h -= depth * (8.2 + 3.0 * (fbm2(x * 0.06 + 3.0, z * 0.06 + 9.0, 2) - 0.5));

  // ---- north plateau and its cliff face ----------------------------------
  const bandX = 1 - smoothstep(40, 66, Math.abs(x - FALLS.x));
  const cliff = smoothstep(-28.6, -32.0, z) * bandX;
  if (cliff > 0) {
    const top =
      12.2 +
      5.0 * fbm2(x * 0.075 + 9.1, 1.7, 2) +
      1.4 * (noise2(x * 0.19 + 2.2, z * 0.19 - 1.1) - 0.5);
    h += (top - h) * cliff * 0.96;
  }

  // ---- stream flume carved into the plateau and through the lip ----------
  if (z < FALLS.lipZ + 0.6) {
    const d = FALLS.lipZ - z;
    const dd = Math.abs(x - upperStreamX(z));
    const w = 2.1 + 0.9 * smoothstep(0, 46, d);
    const cut = smoothstep(w, w * 0.3, dd) * smoothstep(-0.7, 2.2, d);
    h -= cut * (1.55 + 0.5 * smoothstep(0, 3, d));
  }

  // ---- outflow river valley to the south ---------------------------------
  if (z > 16) {
    const d = z - 16;
    const dd = Math.abs(x - outflowStreamX(z));
    const w = 2.2 + 1.1 * smoothstep(0, 50, d);
    const cut = smoothstep(w, w * 0.28, dd) * smoothstep(0, 5, d);
    // Channel plus a broader shallow draw that descends toward the valley mouth.
    h -= cut * (1.8 + 0.09 * d);
    const draw = smoothstep(w + 9, w * 0.4, dd) * smoothstep(2, 26, d);
    h -= draw * 0.07 * d;
  }

  // ---- waterfall spillway --------------------------------------------------
  // A level rock sill across the falls width right at the lip: the stream runs
  // out over it and pours down the cliff face. Low walls rise on either side so
  // the water is funnelled through the notch and the crest is clean and level.
  if (z > FALLS.lipZ - 4.0 && z < FALLS.lipZ) {
    const dc = Math.abs(x - FALLS.x);
    const k = smoothstep(FALLS.lipZ - 4.0, FALLS.lipZ - 1.6, z); // 0 upstream → 1 at the crest
    const SILL = 11.95;
    const across = smoothstep(2.15, 2.75, dc); // 0 across the notch → 1 outside
    const bank = Math.max(SILL + 0.85, Math.min(h, SILL + 1.7));
    h = lerp(h, lerp(SILL, bank, across), k);
  }

  // ---- mountain ring (ridged noise), with a gap for the outflow valley ----
  const r = Math.hypot(dx, dz - 2);
  if (r > 42) {
    const southOpen = smoothstep(20, 46, z) * (1 - smoothstep(10, 26, Math.abs(x - 3 - 5 * Math.sin(z * 0.03))));
    // Peaks sit further back (r > 100) so their silhouettes rise above the
    // treeline against the sky instead of filling the frame like a wall.
    const mr = smoothstep(50, 140, r);
    const ridge = 1 - Math.abs(2 * fbm2(x * 0.014 + 1.3, z * 0.014 + 7.7, 4) - 1);
    const ridge2 = 1 - Math.abs(2 * fbm2(x * 0.035 - 4.1, z * 0.035 + 2.9, 3) - 1);
    const peakH = Math.pow(mr, 1.55) * (40 + 56 * Math.pow(ridge, 1.25) * (0.55 + 0.45 * ridge2));
    h += peakH * (1 - 0.84 * southOpen);
  }
  return h;
}

/**
 * Bed of the outflow channel: the carved terrain, held up near the lake by a
 * rock lip at the outlet so water spills over a ledge and then drops into the
 * gorge. Used by the 1D river solver and by the lake simulation's notch.
 */
export function outflowLip(z) {
  if (z <= OUTFLOW.mouthZ + 1.2) return OUTFLOW.crest;
  return lerp(OUTFLOW.crest, -7.5, Math.pow(smoothstep(OUTFLOW.mouthZ + 1.2, 27.0, z), 1.1));
}

export function outflowBed(x, z) {
  const h = terrainHeight(x, z);
  // the lip only shapes the first few metres; beyond that it is pure terrain
  return z > OUTFLOW.mouthZ - 0.9 && z < 27.5 ? Math.max(h, outflowLip(z)) : h;
}

/**
 * Bed the lake simulation sees at the outlet: the rock lip with an open notch
 * for the river, closed off by a dry sill just downstream so the flat lake
 * sheet ends there and the river ribbon takes over.
 */
export function outletSimBed(x, z) {
  const h = terrainHeight(x, z);
  if (z <= OUTFLOW.mouthZ - 0.2) return h;
  const dc = Math.abs(x - outflowStreamX(z));
  const open =
    (1 - smoothstep(OUTFLOW.notchHalf - 0.6, OUTFLOW.notchHalf + 0.4, dc)) *
    smoothstep(21.0, 21.6, z) *
    (1 - smoothstep(22.2, 22.9, z));
  const wet = Math.max(h, OUTFLOW.crest);
  const dry = Math.max(h, OUTFLOW.sill);
  return lerp(dry, wet, open);
}

/** Ground slope magnitude (rise / run). */
export function terrainSlope(x, z) {
  const e = 0.8;
  const dx = terrainHeight(x + e, z) - terrainHeight(x - e, z);
  const dz = terrainHeight(x, z + e) - terrainHeight(x, z - e);
  return Math.hypot(dx, dz) / (2 * e);
}

/** Approximate surface normal written into `out` (any object with set()). */
export function terrainNormal(x, z, out) {
  const e = 0.6;
  const dx = terrainHeight(x - e, z) - terrainHeight(x + e, z);
  const dz = terrainHeight(x, z - e) - terrainHeight(x, z + e);
  const len = Math.hypot(dx, 2 * e, dz);
  out.set(dx / len, (2 * e) / len, dz / len);
  return out;
}

/** How much snow lies at a ground point, 0..1. Steep faces stay bare rock. */
export function snowAmount(x, z, h = terrainHeight(x, z)) {
  if (h < SNOW_LINE - 14) return 0;
  const wobble = (fbm2(x * 0.05 + 3.3, z * 0.05 - 6.1, 3) - 0.5) * 16;
  const alt = smoothstep(SNOW_LINE - 4, SNOW_LINE + 14, h + wobble);
  const flat = 1 - smoothstep(0.75, 1.5, terrainSlope(x, z));
  return clamp(alt * flat + alt * 0.25, 0, 1);
}

/** True when a world point is inside the water simulation rectangle. */
export function inWaterRect(x, z, pad = 0) {
  return x > WATER_RECT.x0 + pad && x < WATER_RECT.x1 - pad && z > WATER_RECT.z0 + pad && z < WATER_RECT.z1 - pad;
}

export { clamp, lerp, smoothstep };
