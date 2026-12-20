// Falling water: the main waterfall ribbon, the upper stream on the plateau
// that feeds it, and the outflow river leaving the tarn to the south.
//
// All three share one advected-noise shader. The waterfall uses vertically
// stretched streaks with ragged edges and foam gaps; streams use slower rapids
// with sky-reflecting body colour and lacy bank foam.
import * as THREE from 'three';
import { FALLS, LAKE_LEVEL, OUTFLOW, terrainHeight } from './terrain.js';
import { clamp, lerp, smoothstep } from './util.js';

const FLOW_VERT = /* glsl */ `
  attribute float aFoam;  // 0..1 whitewater tendency for this cross-section (from local speed)
  varying vec2 vUv;
  varying vec3 vWorld;
  varying float vFoam;
  void main() {
    vUv = uv;
    vFoam = aFoam;
    vec4 wp = modelMatrix * vec4( position, 1.0 );
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FLOW_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uSpeed;
  uniform vec2 uRepeat;
  uniform float uFoam;
  uniform float uFall;
  uniform float uEdge;
  uniform float uOpacity;
  uniform float uFadeIn;
  uniform float uFadeOut;
  uniform float uTopFade;
  uniform vec3 uWater;
  uniform vec3 uSkyTop;
  uniform vec3 uSkyHorizon;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uNight;
  uniform vec3 uCamPos;
  varying vec2 vUv;
  varying vec3 vWorld;
  varying float vFoam;

  float hash( vec2 p ) {
    vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
    p3 += dot( p3, p3.yzx + 33.33 );
    return fract( ( p3.x + p3.y ) * p3.z );
  }
  float vnoise( vec2 p ) {
    vec2 i = floor( p );
    vec2 f = fract( p );
    f = f * f * ( 3.0 - 2.0 * f );
    return mix( mix( hash( i ), hash( i + vec2( 1.0, 0.0 ) ), f.x ),
                mix( hash( i + vec2( 0.0, 1.0 ) ), hash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
  }
  float fbm( vec2 p ) {
    float a = 0.5;
    float s = 0.0;
    for ( int i = 0; i < 4; i++ ) {
      s += a * vnoise( p );
      p = p * 2.03 + vec2( 1.7, 9.2 );
      a *= 0.5;
    }
    return s;
  }

  void main() {
    vec2 uv = vUv;
    float across = uv.x;
    float along = uv.y;
    float edge = min( across, 1.0 - across ) * 2.0;
    // uv.y (along) is the travel-time coordinate: the fraction of the total
    // time a parcel of water takes to reach this point. Scrolling at a constant
    // rate in this coordinate makes every streak move at the local water speed
    // (fast down the cascade and over the lip, slow in the wide pool) and the
    // pattern keeps its shape in steady flow.
    float t = uTime * uSpeed;

    // Light that a whitewater surface scatters: sky above, sun on top.
    vec3 foamLit = uSkyTop * 0.34 + uSkyHorizon * 0.4 + uSunColor * 0.62 * max( uSunDir.y * 0.6 + 0.4, 0.0 );
    foamLit *= 1.0 - uNight * 0.6;

    // Advected streak field, stretched along the flow and scrolled downstream.
    vec2 p = vec2( across * uRepeat.x, along * uRepeat.y - t );
    // Lateral meander so streaks are never perfectly parallel.
    p.x += ( vnoise( vec2( along * 4.0 - t * 0.3, 2.3 ) ) - 0.5 ) * ( 0.6 + 1.6 * uFall );
    float body = fbm( p );
    float fine = fbm( p * vec2( 2.7, 2.1 ) + vec2( 4.1, -t * 0.55 ) );
    // Thin fast strands: high across-frequency, slow along-frequency, fast scroll.
    float strands = vnoise( vec2( across * uRepeat.x * 2.2 + ( fine - 0.5 ) * 0.9, along * uRepeat.y * 0.42 - t * 1.4 ) );

    vec3 col;
    float a;

    if ( uFall > 0.5 ) {
      // ---------------- waterfall ----------------
      float w = smoothstep( 0.34, 0.74, body * 0.72 + strands * 0.46 );
      float whiten = clamp( w * 1.15, 0.0, 1.0 );
      vec3 deep = uWater * ( uSkyTop * 0.5 + uSkyHorizon * 0.3 + uSunColor * 0.25 ) * 1.3;
      deep *= 1.0 - uNight * 0.55;
      col = mix( deep, foamLit * 1.12, whiten );
      // Foam gaps: a few translucent streaks where the sheet thins out.
      float gap = smoothstep( 0.62, 0.86, strands ) * ( 1.0 - smoothstep( 0.2, 0.5, body ) );
      a = uOpacity * ( 0.62 + 0.38 * whiten ) * ( 1.0 - gap * 0.45 );
      // Ragged sides, a soft entry over the lip and a dissolve into the pool.
      float e = edge + ( fine - 0.5 ) * 0.42;
      float edgeMask = smoothstep( 0.0, uEdge + 0.1, e );
      float topFade = smoothstep( 0.0, uTopFade, along );
      float botFade = 1.0 - smoothstep( 0.93, 1.0, along );
      a *= edgeMask * topFade * botFade;
      // Bright sparkle of individual droplets catching the sun.
      float spark = pow( vnoise( vec2( across * 46.0, along * 120.0 - t * 3.2 ) ), 9.0 ) * 3.2;
      col += foamLit * spark * ( 1.0 - uNight * 0.7 );
      // Shade the top lip slightly (it is still in the flume's shadow).
      col *= 0.86 + 0.14 * smoothstep( 0.0, 0.16, along );
    } else {
      // ---------------- stream ----------------
      vec3 V = normalize( uCamPos - vWorld );
      float fres = pow( 1.0 - clamp( V.y, 0.0, 1.0 ), 3.0 );
      vec3 lightIn = uSkyTop * 0.2 + uSkyHorizon * 0.42 + uSunColor * ( 0.1 + 0.36 * max( uSunDir.y, 0.0 ) );
      lightIn *= 1.0 - uNight * 0.6;
      vec3 bodyCol = uWater * lightIn * 2.1;
      col = mix( bodyCol, uSkyHorizon * 0.85, 0.1 + 0.4 * fres );
      // Whitewater forms where the flow is fast and turbulent: vFoam follows the
      // local velocity from the 1D solver, so the narrow gorge froths, the lip
      // breaks into small rapids and the wide valley pool runs clear.
      float fv = clamp( vFoam, 0.0, 1.0 );
      float th = 0.75 - 0.24 * uFoam * ( 0.22 + 0.95 * fv );
      float rapids = smoothstep( th, th + 0.16, body * 0.78 + fine * 0.3 );
      float streak = smoothstep( 0.62, 0.84, strands * 0.6 + fine * 0.5 ) * ( 0.12 + 0.5 * fv ) * ( 0.5 + uFoam );
      float white = clamp( rapids * ( 0.25 + 0.75 * fv ) + streak, 0.0, 1.0 );
      // Lacy foam at the banks: thin and broken up so it never reads as a solid
      // white border, a little stronger where the water is slow and shallow.
      float laceN = smoothstep( 0.38, 0.78, vnoise( vec2( across * 2.4 + t * 0.8, along * 30.0 - t * 1.1 ) ) );
      float lace = ( 1.0 - smoothstep( 0.0, 0.22, edge + ( fine - 0.5 ) * 0.3 ) ) * laceN * ( 0.35 + 0.3 * ( 1.0 - fv ) );
      white = clamp( white + lace, 0.0, 1.0 );
      col = mix( col, foamLit * 1.05, white * 0.88 );
      float spark = pow( vnoise( vec2( across * 30.0, along * 160.0 - t * 2.4 ) ), 10.0 ) * 2.4;
      col += foamLit * spark * ( 0.25 + 0.45 * fv );
      float e = edge + ( fine - 0.5 ) * 0.24;
      a = uOpacity * smoothstep( 0.0, 0.14, e );
      // Streams fade in/out at their far ends so they never end in a hard line.
      a *= smoothstep( 0.0, uFadeIn, along ) * ( 1.0 - smoothstep( 1.0 - uFadeOut, 1.0, along ) );
    }

    // Distance fog blends the water into the valley haze.
    float dist = length( uCamPos - vWorld );
    float fogF = 1.0 - exp( -uFogDensity * uFogDensity * dist * dist );
    col = mix( col, uFogColor, clamp( fogF, 0.0, 1.0 ) );

    if ( a < 0.004 ) discard;
    gl_FragColor = vec4( col, clamp( a, 0.0, 1.0 ) );
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Build a ribbon strip from rows of [left, right] endpoints. uv.y holds the
 * travel-time coordinate along the ribbon (the waterfall sets it to tt / T,
 * rivers fill it in from the 1D solver each frame). aFoam is the per-row
 * whitewater tendency.
 */
function buildRibbon(rows, repeatY = 1) {
  const n = rows.length;
  const pos = new Float32Array(n * 6);
  const uv = new Float32Array(n * 4);
  const foam = new Float32Array(n * 2).fill(1);
  const idx = [];
  for (let i = 0; i < n; i++) {
    const r = rows[i];
    pos[i * 6] = r.l[0];
    pos[i * 6 + 1] = r.l[1];
    pos[i * 6 + 2] = r.l[2];
    pos[i * 6 + 3] = r.r[0];
    pos[i * 6 + 4] = r.r[1];
    pos[i * 6 + 5] = r.r[2];
    uv[i * 4] = 0;
    uv[i * 4 + 1] = r.v;
    uv[i * 4 + 2] = 1;
    uv[i * 4 + 3] = r.v;
    if (i < n - 1) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('aFoam', new THREE.BufferAttribute(foam, 1));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

function makeFlowMaterial(opts) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSpeed: { value: opts.speed },
      uRepeat: { value: new THREE.Vector2(opts.repeatX, opts.repeatY) },
      uFoam: { value: opts.foam ?? 0.5 },
      uFall: { value: opts.fall ? 1 : 0 },
      uEdge: { value: opts.edge ?? 0.12 },
      uOpacity: { value: opts.opacity ?? 1 },
      uFadeIn: { value: opts.fadeIn ?? 0.04 },
      uFadeOut: { value: opts.fadeOut ?? 0.004 },
      uTopFade: { value: opts.topFade ?? 0.012 },
      uWater: { value: new THREE.Color(opts.water ?? 0x1f5a55) },
      uSkyTop: { value: new THREE.Color(0x2e6bc5) },
      uSkyHorizon: { value: new THREE.Color(0xbcd8ee) },
      uSunColor: { value: new THREE.Color(0xfff6e6) },
      uSunDir: { value: new THREE.Vector3(0.3, 0.6, -0.5) },
      uFogColor: { value: new THREE.Color(0x9dbdcc) },
      uFogDensity: { value: 0.006 },
      uNight: { value: 0 },
      uCamPos: { value: new THREE.Vector3() },
    },
    vertexShader: FLOW_VERT,
    fragmentShader: FLOW_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

export function createWaterfall(scene, rivers = {}) {
  // ---------------- waterfall ribbon ----------------
  // The sheet starts at the surface of the stream where it leaves the spillway
  // sill, so the stream pours straight over the lip onto the fall.
  const upper = rivers.upper || null;
  const lipY = upper ? upper.eta[upper.nodes - 1] + 0.045 : terrainHeight(FALLS.x, FALLS.lipZ) + 0.1;
  const drop = lipY - (LAKE_LEVEL - 0.05);
  const g = 9.8;
  const T = Math.sqrt((2 * drop) / g);
  const endZ = -28.15;
  const v0 = (endZ - FALLS.lipZ) / T;
  const rows = [];
  const N = 64;
  for (let i = 0; i < N; i++) {
    const s = i / (N - 1);
    const tt = s * T;
    const y = lipY - 0.5 * g * tt * tt;
    const z = FALLS.lipZ + v0 * tt;
    const hw = FALLS.width * 0.5 * (1 + 0.3 * Math.pow(s, 1.25));
    // Slight outward bow in the middle as the sheet spreads on the way down.
    const bow = 0.22 * Math.sin(s * Math.PI);
    rows.push({
      l: [FALLS.x - hw, y, z - bow * 0.3],
      r: [FALLS.x + hw, y, z + bow],
      v: s,
    });
  }
  const fallsRepeatY = 2.4;
  const fallsGeo = buildRibbon(rows, fallsRepeatY);
  // v on the fall rows is tt / T (travel time over the whole drop), so the
  // scroll rate repeatY / T moves the spray at the true free-fall speed.
  const fallsMat = makeFlowMaterial({ speed: fallsRepeatY / T, repeatX: 5.5, repeatY: fallsRepeatY, fall: true, edge: 0.1, opacity: 0.96, water: 0x2a5f70 });
  const fallsMesh = new THREE.Mesh(fallsGeo, fallsMat);
  fallsMesh.name = 'waterfall';
  fallsMesh.renderOrder = 3;
  fallsMesh.frustumCulled = false;
  scene.add(fallsMesh);

  // A darker back sheet a few centimetres behind gives the fall depth.
  const backRows = rows.map((r) => ({
    l: [r.l[0] * 1.0 + (FALLS.x - r.l[0]) * 0.16, r.l[1] + 0.02, r.l[2] - 0.16],
    r: [r.r[0] + (FALLS.x - r.r[0]) * 0.16, r.r[1] + 0.02, r.r[2] - 0.16],
    v: r.v,
  }));
  // The back sheet starts lower down the fall so it never pokes up past the lip.
  const backMat = makeFlowMaterial({ speed: 2.0 / T, repeatX: 4.2, repeatY: 2.0, fall: true, edge: 0.16, opacity: 0.72, water: 0x173f52, topFade: 0.1 });
  const backGeo = buildRibbon(backRows, fallsRepeatY);
  const backMesh = new THREE.Mesh(backGeo, backMat);
  backMesh.name = 'waterfall-back';
  backMesh.renderOrder = 2;
  backMesh.frustumCulled = false;
  scene.add(backMesh);

  // ---------------- river ribbons (hydrology-driven) ----------------
  // Each row's width, height and flow speed come from the 1D river state:
  // the ribbon is the water surface, half as wide as the wetted top width.
  function makeRiverRibbon(river, opts) {
    const n = river.nodes;
    const { repeatY, ...matOpts } = opts;
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(n * 6);
    const uv = new Float32Array(n * 4);
    const fm = new Float32Array(n * 2);
    const idx = [];
    for (let i = 0; i < n; i++) {
      uv[i * 4] = 0;
      uv[i * 4 + 1] = i / (n - 1); // travel-time fraction, updated from the solver each frame
      uv[i * 4 + 2] = 1;
      uv[i * 4 + 3] = i / (n - 1);
      if (i < n - 1) {
        const a = i * 2;
        idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('aFoam', new THREE.BufferAttribute(fm, 1));
    geo.setIndex(idx);
    const mat = makeFlowMaterial({ ...matOpts, repeatY, speed: repeatY / 30 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = opts.name || 'river';
    mesh.renderOrder = 1;
    mesh.frustumCulled = false;
    scene.add(mesh);
    return { mesh, geo, mat };
  }

  // Whitewater tendency from the local mean speed: a slow pool runs clear,
  // rapids and the lip (v > ~1.2 m/s) break white.
  const foamAtSpeed = (u) => smoothstep(0.55, 1.55, Math.abs(u));

  const MIN_U = 0.12; // m/s floor for the travel-time integral (never divide by ~0)

  function writeRiver(rib, river, opts) {
    const { geo, mat } = rib;
    const n = river.nodes;
    const pos = geo.attributes.position;
    const uv = geo.attributes.uv;
    const fm = geo.attributes.aFoam;
    // Travel time from the upstream end to each node: phi[i] = ∫ ds / u.
    // The shader scrolls at repeatY / phiTotal tiles per second, which makes
    // the pattern move at the local velocity of each reach.
    const phi = new Float32Array(n);
    let phiTot = 0;
    for (let i = 1; i < n; i++) {
      const u0 = Math.max(Math.abs(river.u[i - 1]), MIN_U);
      const u1 = Math.max(Math.abs(river.u[i]), MIN_U);
      phiTot += (river.dsF[i - 1] * 2) / (u0 + u1);
      phi[i] = phiTot;
    }
    if (!(phiTot > 0)) phiTot = 1;
    for (let i = 0; i < n; i++) {
      const pi = Math.max(0, i - 1);
      const ni = Math.min(n - 1, i + 1);
      let tx = river.xs[ni] - river.xs[pi];
      let tz = river.zs[ni] - river.zs[pi];
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl;
      tz /= tl;
      const rx = tz;
      const rz = -tx;
      let cz = river.zs[i];
      let hw = clamp(river.topW[i] * 0.5 + opts.bankPad, opts.minHalf, opts.maxHalf);
      let cx = river.xs[i];
      let y = river.eta[i] + opts.lift;
      let foam = foamAtSpeed(river.u[i]);
      if (opts.enterY !== undefined) {
        // Tuck the first metres under the lake sheet so there is no seam.
        const k = smoothstep(opts.enterZ - 0.5, opts.enterZ + 1.3, cz);
        y = lerp(opts.enterY, y, k);
      }
      if (opts.exitTo) {
        // Pour-over: the last rows ease onto the top of the waterfall sheet
        // (same centre, width and lip height) so the stream visibly runs out
        // over the sill and onto the fall instead of ending at the edge.
        const ex = opts.exitTo;
        const k = smoothstep(ex.lipZ - ex.span, ex.lipZ - 0.02, cz);
        if (k > 0) {
          const tt = Math.max(0, (cz - ex.lipZ) / ex.v0);
          const fy = ex.lipY - 0.5 * ex.g * tt * tt;
          const fs = clamp(tt / ex.T, 0, 1);
          const fhw = ex.hw0 * (1 + 0.3 * Math.pow(fs, 1.25));
          cx = lerp(cx, ex.x, k);
          y = lerp(y, fy, k);
          hw = lerp(hw, fhw, k);
          cz = lerp(cz, ex.lipZ - 0.02, k);
          foam = Math.max(foam, k * 0.9);
        }
      }
      pos.setXYZ(i * 2, cx - rx * hw, y, cz - rz * hw);
      pos.setXYZ(i * 2 + 1, cx + rx * hw, y, cz + rz * hw);
      fm.setX(i * 2, foam);
      fm.setX(i * 2 + 1, foam);
      const along = phi[i] / phiTot;
      uv.array[i * 4 + 1] = along;
      uv.array[i * 4 + 3] = along;
    }
    pos.needsUpdate = true;
    uv.needsUpdate = true;
    fm.needsUpdate = true;
    mat.uniforms.uSpeed.value = opts.repeatY / phiTot;
  }

  const upperRib = rivers.upper
    ? makeRiverRibbon(rivers.upper, {
        name: 'upper-stream', repeatX: 3.2, repeatY: 7.0, foam: 0.8, opacity: 0.97, water: 0x1d5a5c,
        fadeIn: 0.022, fadeOut: 0.0005,
      })
    : null;
  const outRib = rivers.outflow
    ? makeRiverRibbon(rivers.outflow, {
        name: 'outflow-stream', repeatX: 3.4, repeatY: 12.0, foam: 0.75, opacity: 0.97, water: 0x164a4d,
        fadeIn: 0.012, fadeOut: 0.006,
      })
    : null;

  const materials = [fallsMat, backMat];
  if (upperRib) materials.push(upperRib.mat);
  if (outRib) materials.push(outRib.mat);

  const C = new THREE.Color();
  const WHITE = new THREE.Color(1, 1, 1);

  function update(dt, time, sky, camera) {
    if (upperRib && upper) {
      writeRiver(upperRib, upper, {
        bankPad: 0.06, minHalf: 0.35, maxHalf: 2.35, lift: 0.035, repeatY: 7.0,
        exitTo: { x: FALLS.x, lipZ: FALLS.lipZ, lipY, v0, g, T, hw0: FALLS.width * 0.5, span: 1.0 },
      });
    }
    if (outRib && rivers.outflow) {
      writeRiver(outRib, rivers.outflow, {
        bankPad: 0.3, minHalf: 0.4, maxHalf: 2.9, lift: 0.035, repeatY: 12.0,
        enterY: LAKE_LEVEL - 0.03, enterZ: OUTFLOW.mouthZ + 0.6,
      });
    }

    for (const m of materials) m.uniforms.uTime.value = time;
    // Sky-driven lighting for the water.
    for (const m of materials) {
      const u = m.uniforms;
      u.uSunDir.value.copy(sky.sunDir);
      // Derivative-free brightening near the sun for warm glitter.
      C.copy(sky.sunColor);
      u.uSunColor.value.copy(C);
      u.uSkyTop.value.copy(sky.topColor);
      u.uSkyHorizon.value.copy(sky.horizonColor);
      u.uFogColor.value.copy(sky.fogColor);
      u.uFogDensity.value = sky.fogDensity;
      u.uNight.value = sky.night;
      u.uCamPos.value.copy(camera.position);
    }
  }

  return {
    update,
    mesh: fallsMesh,
    lipY,
    pool: { x: FALLS.x, z: endZ + 0.6, y: LAKE_LEVEL, width: FALLS.width * 1.3 },
  };
}
