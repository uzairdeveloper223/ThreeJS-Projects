// Particle layers for Alpine Vale:
//   - drifting snow that always surrounds the camera (GPU, wrapped volume),
//   - rising spray/mist puffs at the waterfall plunge pool (GPU),
//   - a CPU-simulated droplet pool for stone splashes (gravity + drag).
import * as THREE from 'three';
import { mulberry32 } from './util.js';
import { LAKE_LEVEL } from './terrain.js';
import { makePuffTexture } from './textures.js';

const SNOW_VERT = /* glsl */ `
  attribute float aSpeed;
  attribute float aSize;
  attribute float aPhase;
  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uScale;
  uniform vec2 uWindDir;
  uniform float uWind;
  uniform vec2 uCamXZ;
  uniform float uFall;
  uniform float uBox;
  uniform float uHeight;
  varying float vAlpha;

  void main() {
    vec3 p = position;
    // Endless fall: wrap vertically through the volume height.
    p.y = mod( p.y - uTime * uFall * ( 0.6 + 0.75 * aSpeed ), uHeight );
    // Horizontal drift rides the wind, then wraps around the camera.
    vec2 drift = uWindDir * uTime * ( 0.5 + uWind * 2.6 ) * ( 0.5 + 0.7 * aSpeed );
    vec2 rel = mod( p.xz + drift - uCamXZ + uBox * 0.5, uBox ) - uBox * 0.5;
    // Flutter: each flake wanders on its own little Lissajous path.
    rel.x += sin( uTime * ( 0.8 + aSpeed ) + aPhase * 6.283 ) * 0.7;
    rel.y += cos( uTime * ( 0.6 + aSpeed * 0.8 ) + aPhase * 4.0 ) * 0.7;
    vec3 wp = vec3( uCamXZ.x + rel.x, p.y, uCamXZ.y + rel.y );
    vec4 mv = viewMatrix * vec4( wp, 1.0 );
    gl_Position = projectionMatrix * mv;
    // aSize is the flake diameter in metres, projected to pixels at this depth.
    float px = aSize * uScale / max( 0.35, -mv.z );
    gl_PointSize = clamp( px, 0.0, 9.0 * uPixelRatio );
    // Fade flakes that are right against the lens or too far to resolve.
    vAlpha = smoothstep( 0.9, 3.2, -mv.z ) * smoothstep( 0.7, 2.2, px )
      * ( 1.0 - smoothstep( uBox * 0.38, uBox * 0.5, length( rel ) ) );
  }
`;

const SNOW_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vAlpha;

  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length( c );
    float a = smoothstep( 0.5, 0.1, d ) * uOpacity * vAlpha;
    if ( a < 0.004 ) discard;
    gl_FragColor = vec4( uColor, a );
  }
`;

const MIST_VERT = /* glsl */ `
  attribute vec4 aSeed; // x across, y depth, z phase, w speed
  uniform float uTime;
  uniform float uScale;
  uniform vec2 uWindDir;
  uniform float uWind;
  uniform vec3 uPool;
  uniform float uWidth;
  uniform float uRise;
  uniform float uFogDensity;
  varying float vAlpha;
  varying float vFog;

  void main() {
    float speed = 0.11 + 0.08 * aSeed.w;
    float age = fract( uTime * speed + aSeed.z );
    float sx = aSeed.x * 2.0 - 1.0;
    float sz = aSeed.y * 2.0 - 1.0;
    float spread = 0.4 + age * 2.0;
    vec3 p;
    // The plume widens and leans downstream (south) as it climbs, and the wind
    // pushes the whole cloud sideways.
    p.x = uPool.x + sx * uWidth * 0.5 * spread + uWindDir.x * age * ( 1.2 + uWind * 5.0 );
    p.z = uPool.z + sz * 1.2 + age * ( 1.6 + 1.7 * aSeed.w ) + uWindDir.y * age * ( 1.2 + uWind * 5.0 );
    p.y = uPool.y + 0.25 + age * uRise * ( 0.5 + 0.65 * aSeed.w );
    vec4 wp = vec4( p, 1.0 );
    vec4 mv = viewMatrix * wp;
    gl_Position = projectionMatrix * mv;
    float worldSize = mix( 1.4, 6.5, age ) * ( 0.7 + 0.55 * aSeed.y );
    gl_PointSize = clamp( worldSize * uScale / max( 1.0, -mv.z ), 1.0, 880.0 );
    vAlpha = smoothstep( 0.0, 0.12, age ) * pow( 1.0 - age, 1.7 );
    float dist = length( mv.xyz );
    vFog = 1.0 - exp( -uFogDensity * uFogDensity * dist * dist );
  }
`;

const MIST_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec3 uColor;
  uniform vec3 uFogColor;
  uniform float uOpacity;
  varying float vAlpha;
  varying float vFog;

  void main() {
    float tex = texture2D( uMap, gl_PointCoord ).a;
    float a = tex * vAlpha * uOpacity;
    if ( a < 0.003 ) discard;
    vec3 col = mix( uColor, uFogColor, clamp( vFog, 0.0, 1.0 ) );
    gl_FragColor = vec4( col, clamp( a, 0.0, 1.0 ) );
  }
`;

const DROP_VERT = /* glsl */ `
  attribute float aLife;
  attribute float aSize;
  uniform float uScale;
  varying float vLife;
  void main() {
    vLife = aLife;
    vec4 mv = viewMatrix * modelMatrix * vec4( position, 1.0 );
    gl_Position = projectionMatrix * mv;
    float size = aLife > 0.001 ? aSize * uScale / max( 0.6, -mv.z ) : 0.0;
    gl_PointSize = clamp( size, 0.0, 420.0 );
  }
`;

const DROP_FRAG = /* glsl */ `
  uniform vec3 uColor;
  varying float vLife;
  void main() {
    if ( vLife <= 0.001 ) discard;
    vec2 c = gl_PointCoord - 0.5;
    float d = length( c );
    float a = smoothstep( 0.5, 0.08, d ) * clamp( vLife * 1.6, 0.0, 1.0 ) * 0.9;
    if ( a < 0.004 ) discard;
    // Soft highlight offset toward the top-left so droplets read as beads.
    float hl = smoothstep( 0.22, 0.0, length( c + vec2( 0.12, 0.12 ) ) );
    gl_FragColor = vec4( uColor * ( 0.86 + 0.5 * hl ), a );
  }
`;

const MAX_DROPS = 200;

export function createParticles(scene, falls) {
  const rnd = mulberry32(8801);

  // ---------------- snow ----------------
  const SNOW_COUNT = 2000;
  const snowGeo = new THREE.BufferGeometry();
  {
    const pos = new Float32Array(SNOW_COUNT * 3);
    const speed = new Float32Array(SNOW_COUNT);
    const size = new Float32Array(SNOW_COUNT);
    const phase = new Float32Array(SNOW_COUNT);
    const BOX = 96;
    for (let i = 0; i < SNOW_COUNT; i++) {
      pos[i * 3] = (rnd() - 0.5) * BOX;
      pos[i * 3 + 1] = rnd() * 36;
      pos[i * 3 + 2] = (rnd() - 0.5) * BOX;
      speed[i] = rnd();
      // Flake diameters in metres: mostly small powder, a few fat wet flakes.
      size[i] = rnd() < 0.1 ? 0.1 + rnd() * 0.06 : 0.042 + rnd() * 0.06;
      phase[i] = rnd();
    }
    snowGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    snowGeo.setAttribute('aSpeed', new THREE.BufferAttribute(speed, 1));
    snowGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    snowGeo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
  }
  const snowUniforms = {
    uTime: { value: 0 },
    uPixelRatio: { value: 1 },
    uScale: { value: 800 },
    uWindDir: { value: new THREE.Vector2(0.7, -0.4) },
    uWind: { value: 0.3 },
    uCamXZ: { value: new THREE.Vector2() },
    uFall: { value: 1.5 },
    uBox: { value: 96 },
    uHeight: { value: 36 },
    uColor: { value: new THREE.Color(0.95, 0.97, 1) },
    uOpacity: { value: 0.75 },
  };
  const snowMat = new THREE.ShaderMaterial({
    uniforms: snowUniforms,
    vertexShader: SNOW_VERT,
    fragmentShader: SNOW_FRAG,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  const snow = new THREE.Points(snowGeo, snowMat);
  snow.frustumCulled = false;
  snow.renderOrder = 6;
  scene.add(snow);

  // ---------------- waterfall mist ----------------
  const MIST_COUNT = 96;
  const mistGeo = new THREE.BufferGeometry();
  {
    const pos = new Float32Array(MIST_COUNT * 3);
    const seed = new Float32Array(MIST_COUNT * 4);
    for (let i = 0; i < MIST_COUNT; i++) {
      seed[i * 4] = rnd();
      seed[i * 4 + 1] = rnd();
      seed[i * 4 + 2] = rnd();
      seed[i * 4 + 3] = rnd();
    }
    mistGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    mistGeo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
  }
  const mistUniforms = {
    uTime: { value: 0 },
    uScale: { value: 600 },
    uWindDir: { value: new THREE.Vector2(0.7, -0.4) },
    uWind: { value: 0.3 },
    uPool: { value: new THREE.Vector3(falls.pool.x, falls.pool.y, falls.pool.z) },
    uWidth: { value: falls.pool.width },
    uRise: { value: Math.min(11, falls.lipY * 0.72) },
    uMap: { value: makePuffTexture() },
    uColor: { value: new THREE.Color(0.9, 0.94, 0.98) },
    uFogColor: { value: new THREE.Color(0.6, 0.7, 0.8) },
    uFogDensity: { value: 0.006 },
    uOpacity: { value: 0.8 },
  };
  const mistMat = new THREE.ShaderMaterial({
    uniforms: mistUniforms,
    vertexShader: MIST_VERT,
    fragmentShader: MIST_FRAG,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  const mist = new THREE.Points(mistGeo, mistMat);
  mist.frustumCulled = false;
  mist.renderOrder = 5;
  scene.add(mist);

  // ---------------- splash droplets (CPU physics) ----------------
  const dropPos = new Float32Array(MAX_DROPS * 3);
  const dropLife = new Float32Array(MAX_DROPS);
  const dropSize = new Float32Array(MAX_DROPS);
  const dropVel = new Float32Array(MAX_DROPS * 3);
  const dropMax = new Float32Array(MAX_DROPS);
  const dropBase = new Float32Array(MAX_DROPS);
  for (let i = 0; i < MAX_DROPS; i++) dropPos[i * 3 + 1] = -999;
  const dropGeo = new THREE.BufferGeometry();
  dropGeo.setAttribute('position', new THREE.BufferAttribute(dropPos, 3));
  dropGeo.setAttribute('aLife', new THREE.BufferAttribute(dropLife, 1));
  dropGeo.setAttribute('aSize', new THREE.BufferAttribute(dropSize, 1));
  dropGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  const dropUniforms = {
    uScale: { value: 600 },
    uColor: { value: new THREE.Color(0.92, 0.96, 1) },
  };
  const dropMat = new THREE.ShaderMaterial({
    uniforms: dropUniforms,
    vertexShader: DROP_VERT,
    fragmentShader: DROP_FRAG,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  const drops = new THREE.Points(dropGeo, dropMat);
  drops.frustumCulled = false;
  drops.renderOrder = 7;
  scene.add(drops);
  let dropCursor = 0;

  /** Spawn a burst of droplets at a world position (metres). */
  function splash(x, y, z, count = 26, power = 1, biasX = 0, biasZ = 0) {
    for (let k = 0; k < count; k++) {
      const i = dropCursor;
      dropCursor = (dropCursor + 1) % MAX_DROPS;
      const a = rnd() * Math.PI * 2;
      const big = rnd() < 0.16; // a few larger, slower spray blobs
      const r = big ? 0.2 + rnd() * 0.16 : 0.85 + rnd() * 1.9;
      const up = (big ? 1.3 + rnd() * 1.2 : 2.3 + rnd() * 3.1) * power;
      dropPos[i * 3] = x + Math.cos(a) * 0.12;
      dropPos[i * 3 + 1] = y;
      dropPos[i * 3 + 2] = z + Math.sin(a) * 0.12;
      dropVel[i * 3] = Math.cos(a) * r * power + biasX;
      dropVel[i * 3 + 1] = up;
      dropVel[i * 3 + 2] = Math.sin(a) * r * power + biasZ;
      dropMax[i] = big ? 0.45 + rnd() * 0.35 : 0.55 + rnd() * 0.55;
      dropLife[i] = dropMax[i];
      dropBase[i] = big ? 0.28 + rnd() * 0.22 : 0.05 + rnd() * 0.085;
      dropSize[i] = dropBase[i];
    }
  }

  function stepDrops(dt) {
    let any = false;
    for (let i = 0; i < MAX_DROPS; i++) {
      if (dropLife[i] <= 0) continue;
      any = true;
      dropLife[i] -= dt;
      if (dropLife[i] <= 0) {
        dropLife[i] = 0;
        dropPos[i * 3 + 1] = -999;
        continue;
      }
      // Gravity plus quadratic air drag; big spray blobs are much draggier.
      const ix = i * 3;
      const drag = dropBase[i] > 0.2 ? 2.2 : 0.35;
      dropVel[ix + 1] -= 9.8 * dt;
      dropVel[ix] -= dropVel[ix] * drag * dt;
      dropVel[ix + 1] -= dropVel[ix + 1] * drag * dt;
      dropVel[ix + 2] -= dropVel[ix + 2] * drag * dt;
      dropPos[ix] += dropVel[ix] * dt;
      dropPos[ix + 1] += dropVel[ix + 1] * dt;
      dropPos[ix + 2] += dropVel[ix + 2] * dt;
      // Droplets that fall back into the tarn vanish.
      if (dropPos[ix + 1] < LAKE_LEVEL - 0.05 && dropVel[ix + 1] < 0) {
        dropLife[i] = 0;
        dropPos[ix + 1] = -999;
      }
      const f = dropLife[i] / dropMax[i];
      dropSize[i] = dropBase[i] * (dropBase[i] > 0.2 ? 0.55 + 0.9 * (1 - f) : 0.75 + 0.25 * f);
    }
    if (any) {
      dropGeo.attributes.position.needsUpdate = true;
      dropGeo.attributes.aLife.needsUpdate = true;
      dropGeo.attributes.aSize.needsUpdate = true;
    }
  }

  let pixelScale = 600;

  function update(dt, time, wind, sky, camera, viewHeightPx, pixelRatio) {
    // pixels-per-metre at 1 m for point sprites.
    const fovRad = THREE.MathUtils.degToRad(camera.fov);
    pixelScale = viewHeightPx / (2 * Math.tan(fovRad / 2));
    snowUniforms.uTime.value = time;
    snowUniforms.uScale.value = pixelScale;
    snowUniforms.uWindDir.value.set(wind.dirX, wind.dirZ);
    snowUniforms.uWind.value = wind.wind;
    snowUniforms.uCamXZ.value.set(camera.position.x, camera.position.z);
    snowUniforms.uPixelRatio.value = pixelRatio;
    snowUniforms.uOpacity.value = 0.72 + 0.14 * sky.night;

    // Light colours follow the sky.
    const day = 1 - sky.night * 0.72;
    snowUniforms.uColor.value.copy(sky.sunColor).lerp(sky.horizonColor, 0.45).multiplyScalar(day);

    mistUniforms.uTime.value = time;
    mistUniforms.uWindDir.value.set(wind.dirX, wind.dirZ);
    mistUniforms.uWind.value = wind.wind;
    mistUniforms.uFogColor.value.copy(sky.fogColor);
    mistUniforms.uFogDensity.value = sky.fogDensity;
    // Mist is lit by the sun from behind/above plus the sky dome.
    mistUniforms.uColor.value
      .copy(sky.topColor)
      .multiplyScalar(0.34)
      .add(tmpColor.copy(sky.horizonColor).multiplyScalar(0.42))
      .add(tmpColor.copy(sky.sunColor).multiplyScalar(0.5 * day));

    dropUniforms.uColor.value.copy(sky.topColor).multiplyScalar(0.3).add(tmpColor.copy(sky.sunColor).multiplyScalar(0.72 * day)).addScalar(0.12 * day);

    mistUniforms.uScale.value = pixelScale;
    dropUniforms.uScale.value = pixelScale;

    stepDrops(dt);
  }

  const tmpColor = new THREE.Color();

  return { update, splash, snow, mist, drops };
}
