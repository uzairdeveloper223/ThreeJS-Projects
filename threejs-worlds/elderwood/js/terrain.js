// Terrain: rolling forest floor with a clearing in the middle and a raised rim
// so the forest feels enclosed even without a horizon mesh.
import { fbm2, noise2, smoothstep, clamp } from './util.js';

export const TERRAIN_SIZE = 180;
export const CLEARING_RADIUS = 16;
export const FOREST_INNER = 17.5;
export const FOREST_OUTER = 76;

export const WORLD = {
  sunAzimuth: -0.5, // radians around the -Z axis; sun sits ahead-left of the start camera
  shadowRadius: 32,
};

/** Height of the forest floor at world x/z. */
export function terrainHeight(x, z) {
  const r = Math.hypot(x, z);

  // Rolling undulation, quieter in the clearing.
  let h = (fbm2(x * 0.032 + 11.3, z * 0.032 - 4.7, 3) - 0.5) * 5.2;
  h += (noise2(x * 0.11 + 2.2, z * 0.11 + 7.9) - 0.5) * 0.9;

  // Clearing is a gentle bowl.
  const clearing = 1 - smoothstep(CLEARING_RADIUS - 7, CLEARING_RADIUS + 2.5, r);
  h = h * (1 - 0.8 * clearing) - clearing * 0.25;

  // Outer rim rises so tree crowns fill the horizon.
  const rimNoise = 0.72 + 0.5 * fbm2(x * 0.05 + 5, z * 0.05 + 9, 2);
  h += smoothstep(FOREST_OUTER - 34, FOREST_OUTER + 6, r) * 11 * rimNoise;

  return h;
}

/** Approximate ground normal slope 0..1 (0 = flat). Used to keep trees off cliffs. */
export function terrainSlope(x, z) {
  const e = 0.7;
  const dx = terrainHeight(x + e, z) - terrainHeight(x - e, z);
  const dz = terrainHeight(x, z + e) - terrainHeight(x, z - e);
  return Math.hypot(dx, dz) / (2 * e);
}

/** True when a point is inside the walkable forest area. */
export function inForest(x, z, pad = 0) {
  const r = Math.hypot(x, z);
  return r > FOREST_INNER + pad && r < FOREST_OUTER - pad;
}

export { clamp };
