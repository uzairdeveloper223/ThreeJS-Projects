// Procedural wind field shared by every swaying material.
//
// Instead of one global sine wave, the wind is a small simulation:
//   - a slowly wandering wind direction,
//   - an ambient turbulence base that never repeats (noise sampled at world position),
//   - gust fronts: bands of fast air that travel across the forest along the wind
//     direction, spawned by ambient weather or when the player sends a gust.
// The same uniforms feed the vertex shaders (via GLSL below) and the CPU helpers
// used by particles and audio, so what you hear and see is the same wind.
import * as THREE from 'three';

export const MAX_FRONTS = 4;

export const windUniforms = {
  uTime: { value: 0 },
  uWindDir: { value: new THREE.Vector2(1, 0) },
  uWindBase: { value: 0.35 },
  uGusts: { value: Array.from({ length: MAX_FRONTS }, () => new THREE.Vector4()) },
  uGustCount: { value: 0 },
  uPlayerPos: { value: new THREE.Vector3(999, 0, 999) },
};

// GLSL injected into the vertex shaders of swaying / trample-able materials.
export const WIND_GLSL = /* glsl */ `
  uniform float uTime;
  uniform vec2 uWindDir;
  uniform float uWindBase;
  uniform vec4 uGusts[${MAX_FRONTS}];
  uniform float uGustCount;
  uniform vec3 uPlayerPos;

  float ewHash( vec2 p ) {
    p = fract( p * vec2( 123.34, 456.21 ) );
    p += dot( p, p + 45.32 );
    return fract( p.x * p.y );
  }

  float ewNoise( vec2 p ) {
    vec2 i = floor( p );
    vec2 f = fract( p );
    f = f * f * ( 3.0 - 2.0 * f );
    float a = ewHash( i );
    float b = ewHash( i + vec2( 1.0, 0.0 ) );
    float c = ewHash( i + vec2( 0.0, 1.0 ) );
    float d = ewHash( i + vec2( 1.0, 1.0 ) );
    return mix( mix( a, b, f.x ), mix( c, d, f.x ), f.y );
  }

  // Local wind amount at a world xz position. Mirrors Wind.sample() on the CPU.
  float ewWind( vec2 p ) {
    float along = dot( p, uWindDir );
    float across = dot( p, vec2( -uWindDir.y, uWindDir.x ) );
    float und = ewNoise( vec2( along * 0.085 - uTime * 0.72, across * 0.06 + uTime * 0.09 ) );
    float turb = ewNoise( p * 0.17 + vec2( uTime * 0.41, -uTime * 0.3 ) );
    float w = uWindBase * ( 0.3 + 0.9 * und + 0.45 * turb );
    for ( int i = 0; i < ${MAX_FRONTS}; i++ ) {
      if ( float( i ) < uGustCount ) {
        vec4 G = uGusts[ i ];
        float d = dot( p - G.xy, uWindDir );
        float band = exp( -( d * d ) / max( 0.01, G.z * G.z ) );
        float rip = 0.62 + 0.62 * ewNoise( p * 0.21 + vec2( uTime * 1.3, -uTime * 0.85 ) );
        w += band * G.w * rip;
      }
    }
    return w;
  }
`;

const TAU = Math.PI * 2;

export function createWind() {
  const fronts = [];
  let time = 0;
  let angle = 2.35; // wind blows roughly across the clearing, toward -x / -z
  let base = 0.35;
  let nextAmbient = 6 + Math.random() * 6;
  const dir = { x: Math.cos(angle), z: Math.sin(angle) };
  const state = {
    base: 0.35,
    gust: 0,
    wind: 0.35,
    dirX: dir.x,
    dirZ: dir.z,
    label: 'Gentle breeze',
  };

  function spawn(strength, upwind = 46, width = 5.5, speed = 15) {
    // Start upwind of the glade so the front sweeps across the visible forest.
    const perpX = -dir.z;
    const perpZ = dir.x;
    const side = (Math.random() - 0.5) * 46;
    let front = fronts.find((f) => f.strength < strength || f.life > 9.5);
    if (!front) {
      if (fronts.length >= MAX_FRONTS) front = fronts.shift();
      front = { x: 0, z: 0, halfWidth: width, strength: 0, speed, age: 0, life: 10, seed: 0 };
      fronts.push(front);
    }
    front.x = dir.x * -upwind + perpX * side;
    front.z = dir.z * -upwind + perpZ * side;
    front.halfWidth = width;
    front.strength = strength;
    front.speed = speed;
    front.age = 0;
    front.life = 11;
    front.seed = Math.random() * 100;
    return front;
  }

  /** Send a full gust from the player (or an ambient gust from the weather). */
  function triggerGust(strength = 1) {
    return spawn(strength, 40 + Math.random() * 10, 4.6 + Math.random() * 3.2, 13 + Math.random() * 5);
  }

  function update(dt, t) {
    time = t;
    // Wind direction wanders procedurally.
    angle = 2.35 + 0.55 * Math.sin(t * 0.043) + 0.28 * Math.sin(t * 0.11 + 1.7);
    dir.x = Math.cos(angle);
    dir.z = Math.sin(angle);

    // Ambient turbulence base, layered so it never loops.
    base = 0.3 + 0.15 * Math.sin(t * 0.13) + 0.08 * Math.sin(t * 0.317 + 1.2) + 0.05 * Math.sin(t * 0.73 + 0.4);

    // Advance gust fronts along the wind direction.
    let gustMax = 0;
    for (let i = fronts.length - 1; i >= 0; i--) {
      const f = fronts[i];
      f.age += dt;
      f.x += dir.x * f.speed * dt;
      f.z += dir.z * f.speed * dt;
      // Soft rise and long tail.
      const rise = Math.min(1, f.age / 1.1);
      const fall = Math.max(0, 1 - Math.max(0, f.age - 4.5) / (f.life - 4.5));
      const envelope = rise * fall * fall;
      f.current = envelope;
      const dist = Math.hypot(f.x, f.z);
      if (f.age > f.life || (f.age > 3 && dist > 95)) {
        fronts.splice(i, 1);
        continue;
      }
      gustMax = Math.max(gustMax, f.strength * envelope);
    }

    // Ambient weather: occasional lighter gusts roll through on their own.
    if (t > nextAmbient) {
      nextAmbient = t + 13 + Math.random() * 16;
      spawn(0.5 + Math.random() * 0.45, 52 + Math.random() * 10, 6 + Math.random() * 4, 10 + Math.random() * 5);
    }

    // Upload uniforms.
    windUniforms.uTime.value = t;
    windUniforms.uWindDir.value.set(dir.x, dir.z);
    windUniforms.uWindBase.value = base;
    const n = Math.min(fronts.length, MAX_FRONTS);
    windUniforms.uGustCount.value = n;
    for (let i = 0; i < MAX_FRONTS; i++) {
      const G = windUniforms.uGusts.value[i];
      if (i < n) {
        const f = fronts[i];
        G.set(f.x, f.z, f.halfWidth, f.strength * f.current);
      } else {
        G.set(0, 0, 1, 0);
      }
    }

    state.base = base;
    state.gust = gustMax;
    state.wind = base + gustMax;
    state.dirX = dir.x;
    state.dirZ = dir.z;
    state.label = state.wind > 1.0 ? 'Gusty' : state.wind > 0.58 ? 'Breezy' : state.wind > 0.3 ? 'Gentle breeze' : 'Still';
  }

  /** CPU-side mirror of the shader's ewWind() for audio and particles. */
  function sample(x, z, t = time) {
    const along = x * dir.x + z * dir.z;
    const across = x * -dir.z + z * dir.x;
    const und = cpuNoise(along * 0.085 - t * 0.72, across * 0.06 + t * 0.09);
    const turb = cpuNoise(x * 0.17 + t * 0.41, z * 0.17 - t * 0.3);
    let w = base * (0.3 + 0.9 * und + 0.45 * turb);
    for (const f of fronts) {
      const d = (x - f.x) * dir.x + (z - f.z) * dir.z;
      const band = Math.exp(-(d * d) / Math.max(0.01, f.halfWidth * f.halfWidth));
      const rip = 0.62 + 0.62 * cpuNoise(x * 0.21 + t * 1.3, z * 0.21 - t * 0.85);
      w += band * f.strength * f.current * rip;
    }
    return w;
  }

  function setPlayer(x, z) {
    windUniforms.uPlayerPos.value.set(x, 0, z);
  }

  function clearPlayer() {
    windUniforms.uPlayerPos.value.set(999, 0, 999);
  }

  return { update, triggerGust, sample, setPlayer, clearPlayer, state, fronts, uniforms: windUniforms };
}

// Small JS value-noise used only by sample().
function hash(x, z) {
  let h = Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function cpuNoise(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz);
  const b = hash(ix + 1, iz);
  const c = hash(ix, iz + 1);
  const d = hash(ix + 1, iz + 1);
  return (a + (b - a) * ux) * (1 - uz) + (c + (d - c) * ux) * uz;
}

export { TAU };
