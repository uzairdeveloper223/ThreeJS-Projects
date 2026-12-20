// GPU shallow-water simulation for the tarn.
//
// A heightfield wave equation is integrated in a ping-pong pair of half-float
// render targets:
//   state.r = surface height h (metres, relative to the lake level)
//   state.g = previous height h_prev  (so (h - h_prev) is vertical velocity)
//   state.b = foam / whitewater memory
//   state.a = spare
// Every step:  h_next = h + (h - h_prev) * damp + c^2 * laplacian(h) + forcing
// Wave speed follows sqrt(g * depth) (shallow-water physics), energy is damped
// on dry land, and sources (waterfall plunge, wind pressure, dropped stones)
// inject velocity. A separate bed texture (R = ground height) masks land, lets
// the water shader compute depth and shoreline foam, and is generated from the
// same terrainHeight() the visible terrain mesh uses.
import * as THREE from 'three';
import { terrainHeight, WATER_RECT } from './terrain.js';
import { smoothstep } from './util.js';

export const SIM_SIZE = { low: 112, medium: 160, high: 224 };
export const MAX_SPLASHES = 4;
const FIXED_DT = 1 / 60;
const BED_RES = 256;

// Physical tuning.
const GRAVITY_SCALE = 0.55; // gravity * depth factor → wave speed ~ 6–9 m/s
const DAMP_DEEP = 0.9958;
const DAMP_SHALLOW = 0.974;

const PASS_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4( position.xy, 0.0, 1.0 );
  }
`;

const STEP_FRAG = /* glsl */ `
  uniform sampler2D tPrev;
  uniform sampler2D tBed;
  uniform vec2 uTexel;
  uniform float uTime;
  uniform float uDt;
  uniform float uSpeedK;      // (waveSpeedRef * dt / dx)^2
  uniform vec2 uWindDir;
  uniform float uWind;
  uniform vec4 uSplashes[${MAX_SPLASHES}]; // uv.x, uv.y, radius (uv), velocity impulse
  uniform vec4 uFalls;        // uv.x, uv.y, radius (uv), strength
  uniform vec2 uFallsDir;     // direction of flow away from the plunge (uv space)
  varying vec2 vUv;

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
  // Radial gaussian that is squashed along the flow direction for the plunge pool.
  float poolInfluence( vec2 p, vec4 src, vec2 dir ) {
    vec2 d = p - src.xy;
    float along = dot( d, dir );
    vec2 perpVec = vec2( -dir.y, dir.x );
    float across = dot( d, perpVec );
    // wider across, stretched downstream along the flow
    float a = along < 0.0 ? along * 1.35 : along * 0.62;
    float c = across * 0.95;
    float dist2 = ( a * a + c * c ) / ( src.z * src.z );
    return exp( -dist2 * 3.2 );
  }

  void main() {
    vec4 s = texture2D( tPrev, vUv );
    vec4 bedSample = texture2D( tBed, vUv );
    float bed = bedSample.r;

    float h = s.r;
    float hp = s.g;
    float foam = s.b;

    float hl = texture2D( tPrev, vUv - vec2( uTexel.x, 0.0 ) ).r;
    float hr = texture2D( tPrev, vUv + vec2( uTexel.x, 0.0 ) ).r;
    float hd = texture2D( tPrev, vUv - vec2( 0.0, uTexel.y ) ).r;
    float hu = texture2D( tPrev, vUv + vec2( 0.0, uTexel.y ) ).r;
    // 9-point Laplacian is more isotropic (rounder ripples) than the 5-point one.
    float hll = texture2D( tPrev, vUv + vec2( -uTexel.x, -uTexel.y ) ).r;
    float hrr = texture2D( tPrev, vUv + vec2( uTexel.x, uTexel.y ) ).r;
    float hlr = texture2D( tPrev, vUv + vec2( uTexel.x, -uTexel.y ) ).r;
    float hrl = texture2D( tPrev, vUv + vec2( -uTexel.x, uTexel.y ) ).r;
    float lap = ( 4.0 * ( hl + hr + hd + hu ) + ( hll + hrr + hlr + hrl ) - 20.0 * h ) / 6.0;

    // Dry land: bed above the still water level. Waves die out over the wet/dry band.
    float wet = smoothstep( 0.06, -0.3, bed );
    // Resting water column depth (metres).
    float depth = max( 0.0, -bed );
    // Shallow water: wave speed c = sqrt( g * depth ).
    float c2 = clamp( uSpeedK * ( 0.25 + depth * ${GRAVITY_SCALE.toFixed(4)} ), 0.0, 0.235 );
    float damp = mix( ${DAMP_SHALLOW.toFixed(5)}, ${DAMP_DEEP.toFixed(5)}, smoothstep( 0.0, 4.5, depth ) );
    // Extra sponge on the outer border so waves leave instead of reflecting.
    vec2 edge = min( vUv, 1.0 - vUv );
    float sponge = smoothstep( 0.0, 0.05, min( edge.x, edge.y ) );
    damp *= mix( 0.9, 1.0, sponge );

    float vel = ( h - hp ) * damp;

    // --- wind: slow pressure field traveling across the lake + directional bias
    vec2 wp = vUv * vec2( 34.0, 30.0 );
    vec2 wflow = uWindDir * uTime * 0.35;
    float p = vnoise( wp - wflow ) + 0.55 * vnoise( wp * 2.1 - wflow * 1.7 + vec2( 7.3, 2.1 ) ) - 0.775;
    vel += p * uWind * 0.00033 * smoothstep( 0.15, 1.4, depth ) * wet;

    // --- plunge pool: churning column of falling water pushing outwards
    float pool = poolInfluence( vUv, uFalls, uFallsDir ) * wet;
    float churn = 0.55 + 0.45 * sin( uTime * 11.0 + vnoise( vUv * 90.0 + uTime * 2.0 ) * 6.2831 );
    // Signed churn: the pool surface heaves up and dips around the mean instead
    // of pumping the level up, which keeps the wake inside a realistic range.
    vel += pool * uFalls.w * ( churn - 0.45 ) * uDt;
    // ring of turbulence around the plunge
    float ring = smoothstep( 0.0, 0.35, pool ) * ( 1.0 - smoothstep( 0.35, 0.8, pool ) );
    vel += ( vnoise( vUv * 150.0 + vec2( uTime * 1.7, -uTime * 1.3 ) ) - 0.5 ) * ring * uFalls.w * 0.55 * uDt;

    // --- splashes: dropped stones / ice (gaussian velocity impulse)
    float splashFoam = 0.0;
    for ( int i = 0; i < ${MAX_SPLASHES}; i++ ) {
      vec4 sp = uSplashes[ i ];
      if ( sp.w > 0.0001 ) {
        vec2 d = vUv - sp.xy;
        float g = exp( -dot( d, d ) / ( sp.z * sp.z ) * 4.5 );
        // sp.w is a height rate (metres per second): a velocity impulse becomes
        // v * dt of surface displacement this step. The JS side pre-multiplies
        // by 3 / life so the k^2 envelope integrates to the requested kick.
        vel += g * sp.w * uDt;
        splashFoam = max( splashFoam, g );
      }
    }

    float hn = h + vel + c2 * lap;
    // Hard safety clamps keep the integrator from ever blowing up.
    hn = clamp( hn, -0.55, 0.62 ) * wet;

    // --- foam: generated by steep surface velocity, the plunge, and splashes
    float crest = abs( hn - h ) * 26.0;
    float shoreFoam = smoothstep( -1.1, -0.05, bed ) * smoothstep( 0.05, -0.35, bed );
    float foamSrc = clamp( crest + pool * 1.4 + splashFoam * 2.2 + shoreFoam * abs( vel ) * 30.0, 0.0, 1.6 );
    float foamN = max( foam * ( 0.972 - 0.012 * uDt * 60.0 ), foamSrc * 0.9 );
    foamN = clamp( foamN, 0.0, 1.0 );

    gl_FragColor = vec4( hn, h, foamN, 0.0 );
  }
`;

const PROBE_FRAG = /* glsl */ `
  uniform sampler2D tState;
  uniform vec2 uProbes[4];
  void main() {
    vec2 uv = uProbes[ int( gl_FragCoord.x ) ];
    vec4 s = texture2D( tState, uv );
    // Pack the height (range -1..+1 m scaled to 0..1) into RGBA8 fixed point.
    float v = clamp( s.r * 0.4 + 0.5, 0.0, 0.999999 );
    float r = floor( v * 255.0 );
    float g = floor( fract( v * 255.0 ) * 255.0 );
    float b = floor( fract( v * 65025.0 ) * 255.0 );
    float a = floor( fract( v * 16581375.0 ) * 255.0 );
    gl_FragColor = vec4( r, g, b, a ) / 255.0;
  }
`;

function makeBedTexture() {
  const n = BED_RES;
  const data = new Uint16Array(n * n * 4);
  const toHalf = THREE.DataUtils.toHalfFloat;
  const { x0, x1, z0, z1 } = WATER_RECT;
  for (let j = 0; j < n; j++) {
    const z = z0 + ((j + 0.5) / n) * (z1 - z0);
    for (let i = 0; i < n; i++) {
      const x = x0 + ((i + 0.5) / n) * (x1 - x0);
      let h = terrainHeight(x, z);
      // The outflow river descends south of the lake, so the flat lake sheet
      // must not spill into its trench. Raise the simulated bed smoothly
      // across the river mouth into a low sill, so the tarn gets a natural
      // shoreline there (the outflow ribbon mesh carries the flowing river).
      if (z > 21.2) {
        const k = smoothstep(21.2, 23.0, z);
        h += (Math.max(h, 0.6) - h) * k;
      }
      const o = (j * n + i) * 4;
      data[o] = toHalf(h);
      data[o + 1] = toHalf(0);
      data[o + 2] = toHalf(0);
      data[o + 3] = toHalf(1);
    }
  }
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  tex.name = 'alpine.bed';
  return tex;
}

/** World x/z → simulation uv. */
export function worldToUv(x, z, out) {
  const { x0, x1, z0, z1 } = WATER_RECT;
  out.set((x - x0) / (x1 - x0), (z - z0) / (z1 - z0));
  return out;
}

export function createWaterSim(renderer, level = 'medium') {
  const bedTex = makeBedTexture();

  let size = SIM_SIZE[level] || SIM_SIZE.medium;
  let rtA = null;
  let rtB = null;
  const probeRT = new THREE.WebGLRenderTarget(4, 1, {
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
    stencilBuffer: false,
  });

  const passScene = new THREE.Scene();
  const passCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), null);
  quad.frustumCulled = false;
  passScene.add(quad);

  const stateTex = { value: null };
  const windState = { dirX: 0.7, dirZ: -0.4, wind: 0.3, time: 0 };
  const fallsInfo = { u: 0.55, v: 0.2, radius: 0.05, strength: 9, dirX: 0, dirZ: 1 };
  const splashes = []; // { u, v, radius, strength, life, maxLife }
  const probes = [new THREE.Vector2(), new THREE.Vector2(), new THREE.Vector2(), new THREE.Vector2()];

  const stepMat = new THREE.ShaderMaterial({
    uniforms: {
      tPrev: stateTex,
      tBed: { value: bedTex },
      uTexel: { value: new THREE.Vector2(1 / size, 1 / size) },
      uTime: { value: 0 },
      uDt: { value: FIXED_DT },
      uSpeedK: { value: 0.06 },
      uWindDir: { value: new THREE.Vector2(0.7, -0.4) },
      uWind: { value: 0.3 },
      uSplashes: { value: Array.from({ length: MAX_SPLASHES }, () => new THREE.Vector4(0, 0, 0.02, 0)) },
      uFalls: { value: new THREE.Vector4(fallsInfo.u, fallsInfo.v, fallsInfo.radius, fallsInfo.strength) },
      uFallsDir: { value: new THREE.Vector2(0, 1) },
    },
    vertexShader: PASS_VERT,
    fragmentShader: STEP_FRAG,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });

  const probeMat = new THREE.ShaderMaterial({
    uniforms: {
      tState: stateTex,
      uProbes: { value: probes },
    },
    vertexShader: PASS_VERT,
    fragmentShader: PROBE_FRAG,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });

  function buildTargets() {
    if (rtA) rtA.dispose();
    if (rtB) rtB.dispose();
    const opts = {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    };
    rtA = new THREE.WebGLRenderTarget(size, size, opts);
    rtB = new THREE.WebGLRenderTarget(size, size, opts);
    rtA.texture.name = 'alpine.simA';
    rtB.texture.name = 'alpine.simB';

    // The lake starts perfectly flat. Clear both targets to zero.
    const prev = renderer.getRenderTarget();
    const prevColor = renderer.getClearColor(new THREE.Color());
    const prevAlpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(rtA);
    renderer.clear(true, false, false);
    renderer.setRenderTarget(rtB);
    renderer.clear(true, false, false);
    renderer.setRenderTarget(prev);
    renderer.setClearColor(prevColor, prevAlpha);

    stepMat.uniforms.uTexel.value.set(1 / size, 1 / size);
    stepMat.uniforms.uSpeedK.value = Math.pow((6.2 * FIXED_DT * size) / (WATER_RECT.x1 - WATER_RECT.x0), 2);
    stateTex.value = rtA.texture;
  }

  function setLevel(next) {
    const n = SIM_SIZE[next] || SIM_SIZE.medium;
    if (n === size && rtA) return;
    size = n;
    buildTargets();
  }

  let acc = 0;
  let simTime = 0;
  let steps = 0;

  /** Advance the simulation by real seconds (fixed CFL-safe substeps). */
  function update(dt) {
    acc += Math.min(dt, 0.1);
    let n = 0;
    while (acc >= FIXED_DT && n < 3) {
      acc -= FIXED_DT;
      n++;
      substep();
    }
    // Never let the accumulator run away after a stall.
    if (acc > FIXED_DT * 2) acc = 0;
  }

  function substep() {
    simTime += FIXED_DT;
    steps++;
    const u = stepMat.uniforms;
    u.uTime.value = simTime;
    u.uWindDir.value.set(windState.dirX, windState.dirZ);
    u.uWind.value = windState.wind;
    u.uFalls.value.set(fallsInfo.u, fallsInfo.v, fallsInfo.radius, fallsInfo.strength);
    u.uFallsDir.value.set(fallsInfo.dirX, fallsInfo.dirZ);

    // Splashes decay over their lifetime.
    for (let i = splashes.length - 1; i >= 0; i--) {
      const sp = splashes[i];
      sp.life -= FIXED_DT;
      if (sp.life <= 0) splashes.splice(i, 1);
    }
    const arr = u.uSplashes.value;
    for (let i = 0; i < MAX_SPLASHES; i++) {
      const sp = splashes[i];
      if (sp) {
        const k = sp.life / sp.maxLife;
        arr[i].set(sp.u, sp.v, sp.radius, (sp.strength * 3) / sp.maxLife * k * k);
      } else {
        arr[i].set(0, 0, 0.02, 0);
      }
    }

    stateTex.value = rtA.texture;
    quad.material = stepMat;
    renderer.setRenderTarget(rtB);
    renderer.render(passScene, passCam);
    // swap
    const t = rtA;
    rtA = rtB;
    rtB = t;
    stateTex.value = rtA.texture;
  }

  /**
   * Queue a splash impulse (a dropped stone, a floater wake, an ice crack).
   * `strength` is the total surface-height kick in metres at the centre,
   * released as a decaying velocity impulse over `life` seconds.
   */
  function addSplash(x, z, strength = 2.2, radius = 0.03, life = 1.1) {
    const { x0, x1, z0, z1 } = WATER_RECT;
    const u = (x - x0) / (x1 - x0);
    const v = (z - z0) / (z1 - z0);
    if (u < 0.02 || u > 0.98 || v < 0.02 || v > 0.98) return false;
    if (splashes.length >= MAX_SPLASHES) splashes.shift();
    splashes.push({ u, v, radius, strength, life, maxLife: life });
    return true;
  }

  /** Set the waterfall plunge source (world x/z + radius in metres). */
  function setFalls(x, z, radiusM = 2.6, strength = 9) {
    const { x0, x1, z0, z1 } = WATER_RECT;
    fallsInfo.u = (x - x0) / (x1 - x0);
    fallsInfo.v = (z - z0) / (z1 - z0);
    fallsInfo.radius = radiusM / (x1 - x0);
    fallsInfo.strength = strength;
  }

  /** Direction the plunge pool water spreads (unit vector in sim uv space). */
  function setFallsDir(dx, dz) {
    fallsInfo.dirX = dx;
    fallsInfo.dirZ = dz;
  }

  function setWind(dirX, dirZ, wind) {
    windState.dirX = dirX;
    windState.dirZ = dirZ;
    windState.wind = wind;
  }

  function setTime(t) {
    windState.time = t;
  }

  const probeBuf = new Uint8Array(16);

  /**
   * Sample the simulated surface height (metres, relative to lake level) at up
   * to four world positions. Uses a tiny RGBA8 probe pass so the readback works
   * on every GPU without relying on float texture reads.
   */
  function sampleHeights(points) {
    const out = [];
    const { x0, x1, z0, z1 } = WATER_RECT;
    for (let i = 0; i < 4; i++) {
      const p = points[i];
      if (p) probes[i].set((p.x - x0) / (x1 - x0), (p.z - z0) / (z1 - z0));
      else probes[i].set(0.5, 0.5);
    }
    stateTex.value = rtA.texture;
    quad.material = probeMat;
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(probeRT);
    renderer.render(passScene, passCam);
    renderer.readRenderTargetPixels(probeRT, 0, 0, 4, 1, probeBuf);
    renderer.setRenderTarget(prev);
    for (let i = 0; i < points.length && i < 4; i++) {
      const r = probeBuf[i * 4] / 255;
      const g = probeBuf[i * 4 + 1] / 255;
      const b = probeBuf[i * 4 + 2] / 255;
      const a = probeBuf[i * 4 + 3] / 255;
      const v = r + g / 255 + b / 65025 + a / 16581375;
      out.push((v - 0.5) / 0.4);
    }
    return out;
  }

  buildTargets();

  return {
    update,
    addSplash,
    setFalls,
    setFallsDir,
    setWind,
    setTime,
    setLevel,
    sampleHeights,
    get stateTex() {
      return rtA.texture;
    },
    get bedTex() {
      return bedTex;
    },
    get size() {
      return size;
    },
    get time() {
      return simTime;
    },
    get steps() {
      return steps;
    },
    get splashes() {
      return splashes;
    },
    get renderTargets() {
      return { rtA, rtB };
    },
  };
}
