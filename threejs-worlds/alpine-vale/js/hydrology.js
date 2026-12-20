// 1D river hydraulics for Alpine Vale's continuous water chain:
// plateau stream → lip → free-falling sheet → tarn → outflow river.
//
// Each river is a chain of cross-sections along a centreline. Cross-section
// geometry (top width and wetted area versus depth) is measured once from the
// terrain, then depth and discharge are advanced with the local-inertial form
// of the 1D Saint-Venant equations (Bates et al. 2010):
//
//   dA/dt + dQ/ds = 0
//   Q^{n+1} = [Q^n - g A dt (dη/ds)] / [1 + g dt n² |Q| / (A R^{4/3})]
//
// where η is the water surface, A the wetted area, R the hydraulic radius and
// n Manning's roughness. Friction is implicit so the scheme stays stable for
// the steep, shallow mountain channel, and the measured sections mean the flow
// speeds up in narrow rocky reaches and slows down where the valley opens out.
import { clamp, lerp } from './util.js';

const G = 9.81;
const LEVELS = 24;
const DD = 0.14; // depth step of the cross-section tables (m)

function makeSectionTable(bedAt, x, z, half = 9, stepX = 0.14) {
  const n = Math.ceil(half / stepX);
  const ground = new Float32Array(n + 1);
  ground[0] = bedAt(x, z);
  for (let k = 1; k <= n; k++) ground[k] = bedAt(x + k * stepX, z);
  // Left and right bank distance at each depth level: the first place the
  // ground rises to bed + depth while walking outward from the centreline.
  const tw = new Float32Array(LEVELS + 1);
  const area = new Float32Array(LEVELS + 1);
  const rad = new Float32Array(LEVELS + 1);
  const bed = ground[0];
  for (let l = 0; l <= LEVELS; l++) {
    const target = bed + l * DD;
    // right bank
    let xr = half;
    if (l > 0) {
      for (let k = 1; k <= n; k++) {
        if (ground[k] >= target) {
          const g0 = ground[k - 1];
          const g1 = ground[k];
          const f = g1 > g0 ? (target - g0) / (g1 - g0) : 0;
          xr = (k - 1 + f) * stepX;
          break;
        }
      }
    } else xr = 0;
    // left bank (mirror scan)
    let xl = half;
    if (l > 0) {
      for (let k = 1; k <= n; k++) {
        const g = bedAt(x - k * stepX, z);
        if (g >= target) {
          const g0 = k === 1 ? bed : bedAt(x - (k - 1) * stepX, z);
          const f = g > g0 ? (target - g0) / (g - g0) : 0;
          xl = (k - 1 + f) * stepX;
          break;
        }
      }
    } else xl = 0;
    tw[l] = xr + xl;
    if (l > 0) area[l] = area[l - 1] + 0.5 * (tw[l - 1] + tw[l]) * DD;
    rad[l] = area[l] / Math.max(tw[l] + 2 * l * DD, 1e-3);
  }
  return { tw, area, rad };
}

export function createRiver(opts) {
  const {
    zStart, zEnd, nodes, cx, bedAt,
    manning = 0.045,
    minWidth = 0.35,
    retain = true,
    warm = 110, // simulated seconds of spin-up so the river is steady on load
    label = 'river',
  } = opts;

  const xs = new Float32Array(nodes);
  const zs = new Float32Array(nodes);
  const beds = new Float32Array(nodes);
  const tw = new Float32Array(nodes * (LEVELS + 1));
  const area = new Float32Array(nodes * (LEVELS + 1));
  const rad = new Float32Array(nodes * (LEVELS + 1));
  const dsF = new Float32Array(nodes - 1); // spacing of faces
  const dz = (zEnd - zStart) / (nodes - 1);

  for (let i = 0; i < nodes; i++) {
    const z = lerp(zStart, zEnd, i / (nodes - 1));
    zs[i] = z;
    xs[i] = cx(z);
  }

  // Retention level: a stream cannot run below the lowest riffle crest ahead of
  // it, so water pools behind each rock rib and spills over the next one. The
  // envelope is the maximum bed elevation from here to the downstream end.
  const env = new Float32Array(nodes);
  if (retain) {
    env[nodes - 1] = bedAt(xs[nodes - 1], zs[nodes - 1]);
    for (let i = nodes - 2; i >= 0; i--) {
      env[i] = Math.max(bedAt(xs[i], zs[i]), env[i + 1]);
    }
  } else {
    for (let i = 0; i < nodes; i++) env[i] = -Infinity;
  }
  const envAt = (z) => {
    const f = clamp((z - zStart) / dz, 0, nodes - 1);
    const k = Math.min(Math.floor(f), nodes - 2);
    return env[k] + (env[k + 1] - env[k]) * (f - k);
  };
  const effBed = retain ? (x, z) => Math.max(bedAt(x, z), envAt(z)) : bedAt;

  for (let i = 0; i < nodes; i++) {
    const t = makeSectionTable(effBed, xs[i], zs[i]);
    beds[i] = effBed(xs[i], zs[i]);
    tw.set(t.tw, i * (LEVELS + 1));
    area.set(t.area, i * (LEVELS + 1));
    rad.set(t.rad, i * (LEVELS + 1));
  }
  for (let i = 0; i < nodes - 1; i++) {
    dsF[i] = Math.hypot(xs[i + 1] - xs[i], zs[i + 1] - zs[i]);
  }
  let totalLength = 0;
  for (let i = 0; i < nodes - 1; i++) totalLength += dsF[i];

  // State: wetted area at nodes, discharge through faces (i → i+1), plus the
  // inflow boundary and the outflow that leaves the last face.
  const A = new Float32Array(nodes);
  const h = new Float32Array(nodes);
  const eta = new Float32Array(nodes);
  const u = new Float32Array(nodes);
  const q = new Float32Array(nodes); // faces 0..nodes-2 between nodes, last face is the free outfall
  const s = new Float32Array(nodes); // distance from the upstream end
  const topW = new Float32Array(nodes);
  let qIn = 0;
  let qOut = 0;
  let started = false;

  // Seed the river with a thin film everywhere so the first inflow doesn't
  // have to crawl down a dry bed, and pre-fill the pools that form behind
  // downstream ribs (where the raw ground lies well below the retention level)
  // so the backwater is already close to steady state on load.
  for (let i = 0; i < nodes; i++) {
    const base = i * (LEVELS + 1);
    let d0 = invDepth(i, area[base + 2] * 0.6);
    if (retain && env[i] > bedAt(xs[i], zs[i]) + 0.25) d0 = Math.max(d0, 0.44);
    A[i] = areaAt(i, d0);
    h[i] = d0;
  }
  for (let i = 0; i < nodes; i++) s[i] = i === 0 ? 0 : s[i - 1] + dsF[i - 1];

  function areaAt(i, depth) {
    const base = i * (LEVELS + 1);
    const f = clamp(depth / DD, 0, LEVELS - 1e-4);
    const k = Math.floor(f);
    const fr = f - k;
    return area[base + k] * (1 - fr) + area[base + k + 1] * fr;
  }
  function invDepth(i, a) {
    const base = i * (LEVELS + 1);
    if (a <= 0) return 0;
    // linear scan of 25 entries
    for (let k = 1; k <= LEVELS; k++) {
      const a1 = area[base + k];
      if (a <= a1) {
        const a0 = area[base + k - 1];
        const f = a1 > a0 ? (a - a0) / (a1 - a0) : 0;
        return (k - 1 + f) * DD;
      }
    }
    // deeper than the table: extrapolate with the last top width
    const last = area[base + LEVELS];
    const extra = a - last;
    return LEVELS * DD + extra / Math.max(tw[base + LEVELS], 0.2);
  }
  function widthAtDepth(i, depth) {
    const base = i * (LEVELS + 1);
    const f = clamp(depth / DD, 0, LEVELS - 1e-4);
    const k = Math.floor(f);
    const fr = f - k;
    return Math.max(tw[base + k] * (1 - fr) + tw[base + k + 1] * fr, minWidth);
  }
  function radiusAtDepth(i, depth, a) {
    const base = i * (LEVELS + 1);
    const f = clamp(depth / DD, 0, LEVELS - 1e-4);
    const k = Math.floor(f);
    const fr = f - k;
    const r = rad[base + k] * (1 - fr) + rad[base + k + 1] * fr;
    return Math.max(r, a / Math.max(widthAtDepth(i, depth) + 2 * Math.max(depth, 0), 0.1), 0.012);
  }

  function stepOnce(dt) {
    // depths and free surface
    for (let i = 0; i < nodes; i++) {
      h[i] = invDepth(i, A[i]);
      eta[i] = beds[i] + h[i];
    }
    // face discharges: semi-implicit local-inertial update
    for (let i = 0; i < nodes; i++) {
      const q0 = q[i];
      const last = i === nodes - 1;
      const dn = last ? i : i + 1;
      // The free outfall beyond the last node: the valley keeps falling away,
      // so water leaves without a reflecting wall (no waves bouncing back).
      const etaDn = last ? beds[i] - dsF[i - 1] * 0.14 : eta[dn];
      const ds = dsF[Math.min(i, nodes - 2)];
      const up = q0 >= 0 ? i : dn;
      const aUp = Math.max(A[up], 1e-4);
      const hUp = Math.max(h[up], 0.004);
      const rUp = radiusAtDepth(up, hUp, aUp);
      // Cap the water-surface slope: very steep steps (the outlet lip, rock
      // ribs) would otherwise accelerate a 1D column faster than critical.
      const slope = clamp((etaDn - eta[i]) / ds, -0.45, 0.45);
      const num = q0 - G * aUp * dt * slope;
      const den = 1 + (G * dt * manning * manning * Math.abs(q0)) / (aUp * Math.pow(rUp, 4 / 3));
      let qn = num / den;
      // Froude limiter: a free-surface stream in a rough channel does not run
      // far above critical (Fr ≈ 1); this stands in for the convective term.
      const wUp = widthAtDepth(up, hUp);
      const qMax = 1.45 * aUp * Math.sqrt((G * aUp) / wUp);
      if (qn > qMax) qn = qMax;
      else if (qn < -qMax) qn = -qMax;
      q[i] = qn;
    }
    qOut = q[nodes - 1];
    // continuity
    for (let i = 0; i < nodes; i++) {
      const qUp = i === 0 ? qIn : q[i - 1];
      const qDn = q[i];
      A[i] = Math.max(0.0, A[i] + (dt * (qUp - qDn)) / dsF[Math.min(i, nodes - 2)]);
    }
  }

  function run(dt) {
    // wave speed for the CFL condition
    let cmax = 0.5;
    for (let i = 0; i < nodes; i++) {
      const w = widthAtDepth(i, Math.max(h[i], 0.02));
      const c = Math.sqrt(G * Math.max(A[i], 1e-4) / w) + Math.abs(A[i] > 1e-4 ? q[i] / A[i] : 0);
      if (c > cmax) cmax = c;
    }
    let dsMin = 1e9;
    for (let i = 0; i < nodes - 1; i++) dsMin = Math.min(dsMin, dsF[i]);
    const dtCfl = Math.min((0.22 * dsMin) / cmax, 0.05);
    const subs = Math.max(1, Math.ceil(dt / dtCfl));
    const sub = dt / subs;
    for (let k = 0; k < subs; k++) stepOnce(sub);
  }

  function advance(dt) {
    if (!started) {
      // Let a steady flow develop quietly on load so the river is already
      // "there" (pools filled, backwater set) on the first visible frame.
      started = true;
      if (warm > 0) run(warm);
    }
    if (dt > 0) run(dt);
    for (let i = 0; i < nodes; i++) {
      h[i] = invDepth(i, A[i]);
      eta[i] = beds[i] + h[i];
      topW[i] = widthAtDepth(i, h[i]);
      const qq = i === 0 ? qIn : i === nodes - 1 ? q[nodes - 1] : 0.5 * (q[i - 1] + q[i]);
      u[i] = A[i] > 1e-4 ? qq / A[i] : 0;
    }
  }

  return {
    nodes,
    label,
    xs, zs, beds, dsF, s,
    A, h, eta, u, q, topW, totalLength,
    advance,
    setInflow(v) { qIn = v; },
    get inflow() { return qIn; },
    get outflow() { return qOut; },
    widthAtDepth,
    areaAt,
    /** Depth of water at world z (interpolated between nodes). */
    at(z) {
      const f = clamp((z - zStart) / (zEnd - zStart), 0, 1) * (nodes - 1);
      const k = Math.min(Math.floor(f), nodes - 2);
      const fr = f - k;
      return {
        x: xs[k] * (1 - fr) + xs[k + 1] * fr,
        bed: beds[k] * (1 - fr) + beds[k + 1] * fr,
        h: h[k] * (1 - fr) + h[k + 1] * fr,
        u: u[k] * (1 - fr) + u[k + 1] * fr,
        w: topW[k] * (1 - fr) + topW[k + 1] * fr,
        eta: eta[k] * (1 - fr) + eta[k + 1] * fr,
      };
    },
  };
}

export { G as GRAVITY };
