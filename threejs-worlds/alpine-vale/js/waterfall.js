// Falling water: the main waterfall ribbon, the upper stream on the plateau
// that feeds it, and the outflow river leaving the tarn to the south.
//
// All three share one advected-noise shader. The waterfall uses vertically
// stretched streaks with ragged edges and foam gaps; streams use slower rapids
// with sky-reflecting body colour and lacy bank foam.
import * as THREE from 'three';
import { FALLS, LAKE_LEVEL, upperStreamX, outflowStreamX, terrainHeight } from './terrain.js';
import { clamp, lerp, smoothstep } from './util.js';

const FLOW_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorld;
  void main() {
    vUv = uv;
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
      float topFade = smoothstep( 0.0, 0.035, along );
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
      // Rapids: where the advected field crosses a threshold the surface breaks white.
      float th = 0.66 - 0.2 * uFoam;
      float rapids = smoothstep( th, th + 0.2, body * 0.78 + fine * 0.3 );
      float streak = smoothstep( 0.6, 0.82, strands * 0.6 + fine * 0.5 ) * 0.55;
      float white = clamp( rapids + streak * ( 0.4 + uFoam ), 0.0, 1.0 );
      // Lacy foam clinging to both banks.
      float lace = ( 1.0 - smoothstep( 0.0, 0.34, edge + ( fine - 0.5 ) * 0.28 ) ) * 0.62;
      white = clamp( white + lace * ( 0.55 + 0.45 * sin( uTime * 2.1 + along * 40.0 + fine * 6.0 ) ), 0.0, 1.0 );
      col = mix( col, foamLit * 1.05, white * 0.9 );
      float spark = pow( vnoise( vec2( across * 30.0, along * 160.0 - t * 2.4 ) ), 10.0 ) * 2.4;
      col += foamLit * spark * 0.6;
      float e = edge + ( fine - 0.5 ) * 0.3;
      a = uOpacity * smoothstep( 0.0, 0.16, e );
      // Streams fade in/out at their far ends so they never end in a hard line.
      a *= smoothstep( 0.0, uFadeIn, along ) * ( 1.0 - smoothstep( 0.9, 1.0, along ) );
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

/** Build a ribbon strip from rows of [left, right] endpoints. */
function buildRibbon(rows) {
  const n = rows.length;
  const pos = new Float32Array(n * 6);
  const uv = new Float32Array(n * 4);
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
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

/** Rows following a centreline x = cx(z), surface height yAt(z). */
function streamRows(zStart, zEnd, count, cx, yAt, halfWidth, yOff) {
  const rows = [];
  for (let i = 0; i < count; i++) {
    const v = i / (count - 1);
    const z = lerp(zStart, zEnd, v);
    const x = cx(z);
    // Tangent along the centreline → perpendicular (right) vector.
    const x2 = cx(z + 0.5);
    let tx = x2 - x;
    let tz = 0.5;
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl;
    tz /= tl;
    const rx = tz;
    const rz = -tx;
    const hw = halfWidth(v, z);
    const y = yAt(z, x) + yOff;
    rows.push({
      l: [x - rx * hw, y, z - rz * hw],
      r: [x + rx * hw, y, z + rz * hw],
      v,
    });
  }
  return rows;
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

export function createWaterfall(scene) {
  // ---------------- waterfall ribbon ----------------
  const lipY = terrainHeight(FALLS.x, FALLS.lipZ) + 0.1;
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
  const fallsGeo = buildRibbon(rows);
  const fallsMat = makeFlowMaterial({ speed: 0.62, repeatX: 5.5, repeatY: 2.4, fall: true, edge: 0.1, opacity: 0.96, water: 0x2a5f70 });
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
  const backMat = makeFlowMaterial({ speed: 0.47, repeatX: 4.2, repeatY: 2.0, fall: true, edge: 0.16, opacity: 0.72, water: 0x173f52 });
  const backMesh = new THREE.Mesh(buildRibbon(backRows), backMat);
  backMesh.name = 'waterfall-back';
  backMesh.renderOrder = 2;
  backMesh.frustumCulled = false;
  scene.add(backMesh);

  // ---------------- upper stream (plateau → lip) ----------------
  const upperStart = FALLS.lipZ - 0.15;
  const upperEnd = -53;
  const upperRows = streamRows(
    upperStart,
    upperEnd,
    72,
    upperStreamX,
    (z, x) => terrainHeight(x, z) + (z < -34 ? 0.12 : 0.05),
    (v) => 1.5 + 0.7 * Math.pow(v, 1.4),
    0.0,
  );
  // Ramp the ribbon up over the lip so it meets the top of the fall.
  for (let i = 0; i < 4; i++) {
    const r = upperRows[i];
    const lift = (1 - i / 4) * 0.16;
    r.l[1] += lift;
    r.r[1] += lift;
    r.l[2] += lift * 0.4;
    r.r[2] += lift * 0.4;
  }
  const upperMat = makeFlowMaterial({ speed: 0.5, repeatX: 3.2, repeatY: 7.0, foam: 0.75, edge: 0.14, opacity: 0.97, water: 0x1d5a5c, fadeIn: 0.03 });
  const upperMesh = new THREE.Mesh(buildRibbon(upperRows), upperMat);
  upperMesh.name = 'upper-stream';
  upperMesh.renderOrder = 1;
  upperMesh.frustumCulled = false;
  scene.add(upperMesh);

  // ---------------- outflow river (lake → south valley) ----------------
  let z0 = 16;
  while (z0 < 40 && terrainHeight(outflowStreamX(z0), z0) < -0.05) z0 += 0.25;
  z0 = Math.max(21.5, z0 - 1.1);
  const outEnd = 118;
  const outRows = streamRows(
    z0,
    outEnd,
    86,
    outflowStreamX,
    (z, x) => {
      const base = terrainHeight(x, z) + 1.02;
      // Blend up to the lake surface right at the mouth so there is no step.
      return lerp(LAKE_LEVEL - 0.02, base, smoothstep(0, 7, z - z0));
    },
    (v) => 1.35 + 2.2 * Math.pow(v, 0.9),
    0.0,
  );
  const outMat = makeFlowMaterial({ speed: 0.42, repeatX: 3.6, repeatY: 10.0, foam: 0.55, edge: 0.14, opacity: 0.97, water: 0x164a4d, fadeIn: 0.05 });
  const outMesh = new THREE.Mesh(buildRibbon(outRows), outMat);
  outMesh.name = 'outflow-stream';
  outMesh.renderOrder = 1;
  outMesh.frustumCulled = false;
  scene.add(outMesh);

  const materials = [fallsMat, backMat, upperMat, outMat];
  const C = new THREE.Color();
  const WHITE = new THREE.Color(1, 1, 1);

  function update(dt, time, sky, camera) {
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
