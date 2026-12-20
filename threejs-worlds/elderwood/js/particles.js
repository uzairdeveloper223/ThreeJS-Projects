// Points-based particle layers, all animated on the GPU from the shared wind field:
//   - fireflies that blink at night,
//   - sun-lit pollen motes that swirl away from the walker,
//   - torn leaves that lift off the forest floor inside passing gust fronts.
import * as THREE from 'three';
import { mulberry32 } from './util.js';
import { terrainHeight } from './terrain.js';
import { windUniforms, WIND_GLSL } from './wind.js';

const DRIFT_VERT = /* glsl */ `
  attribute float aPhase;
  attribute float aSpeed;
  attribute float aSize;
  uniform float uPixelRatio;
  uniform float uDrift;
  uniform float uPushRadius;
  uniform float uPushStrength;
  varying float vBlink;

  ${WIND_GLSL}

  void main() {
    vec3 p = position;
    float w = ewWind( p.xz );

    // Wind carries motes along the wind direction and makes them tumble.
    p.xz += uWindDir * ( sin( uTime * aSpeed * 0.55 + aPhase ) * 0.9 + w * uDrift );
    p.xz += vec2( -uWindDir.y, uWindDir.x ) * cos( uTime * aSpeed * 0.8 + aPhase * 1.7 ) * ( 0.6 + w );
    p.y += sin( uTime * aSpeed * 1.7 + aPhase * 2.3 ) * 0.35 + w * 0.22 * sin( uTime * 2.1 + aPhase );

    // Anything alive gets swept out of the walker's way.
    vec2 toP = p.xz - uPlayerPos.xz;
    float pl = length( toP ) + 0.001;
    float push = ( 1.0 - smoothstep( 0.2, uPushRadius, pl ) );
    push *= push;
    p.xz += ( toP / pl ) * push * uPushStrength;
    p.y += push * 0.5;

    vec4 mv = modelViewMatrix * vec4( p, 1.0 );
    gl_Position = projectionMatrix * mv;
    gl_PointSize = clamp( aSize * uPixelRatio * ( 150.0 / max( 1.0, -mv.z ) ), 1.0, 46.0 );

    float blink = 0.5 + 0.5 * sin( uTime * ( 1.1 + aSpeed * 1.4 ) + aPhase * 9.0 );
    vBlink = smoothstep( 0.3, 0.95, blink );
  }
`;

const DRIFT_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uBlink;
  varying float vBlink;

  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float r = length( c ) * 2.0;
    float glow = pow( smoothstep( 1.0, 0.0, r ), 2.4 ) + smoothstep( 0.16, 0.0, r ) * 1.3;
    float a = glow * mix( 1.0, vBlink, uBlink ) * uOpacity;
    if ( a < 0.004 ) discard;
    gl_FragColor = vec4( uColor * a, a );
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const LEAF_VERT = /* glsl */ `
  attribute float aPhase;
  attribute float aSpeed;
  attribute float aSpin;
  attribute vec3 aColor;
  uniform float uPixelRatio;
  uniform vec2 uLeafDrift;
  uniform float uWrap;
  varying vec3 vColor;
  varying float vVis;
  varying float vRot;

  ${WIND_GLSL}

  void main() {
    vec3 p = position;
    float w = ewWind( p.xz );

    // Leaves ride the accumulated wind drift, wrapping around the forest.
    vec2 dr = uLeafDrift * ( 0.75 + 0.5 * aSpeed );
    p.xz = mod( p.xz + dr + uWrap * 0.5, uWrap ) - uWrap * 0.5;
    float w2 = ewWind( p.xz );
    // Flutter sideways and bounce in the air while airborne.
    float lift = sin( uTime * ( 1.4 + aSpeed * 1.3 ) + aPhase * 4.0 );
    p.xz += uWindDir * w2 * 1.9;
    p.xz += vec2( -uWindDir.y, uWindDir.x ) * ( 0.6 + w2 * 0.8 ) * sin( uTime * 2.3 * aSpin + aPhase * 3.1 );
    p.y += lift * ( 0.25 + w2 * 0.55 ) + w2 * 0.9 * ( 0.5 + 0.5 * sin( uTime * 0.9 + aPhase ) );
    p.y += w2 * 0.35;

    vec4 mv = modelViewMatrix * vec4( p, 1.0 );
    gl_Position = projectionMatrix * mv;

    // Only show leaves where the wind is actually lifting them.
    float vis = smoothstep( 0.62, 1.35, w2 );
    vis *= smoothstep( 0.8, 3.5, -mv.z ); // fade out right in front of the lens
    vVis = vis;
    vColor = aColor;
    vRot = aPhase * 2.0 + uTime * ( 1.5 + aSpeed * 2.5 ) * aSpin;
    gl_PointSize = clamp( ( 9.0 + 5.0 * aSpeed ) * uPixelRatio * ( 12.0 / max( 1.0, -mv.z ) ), 1.5, 34.0 * uPixelRatio );
  }
`;

const LEAF_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vVis;
  varying float vRot;

  void main() {
    if ( vVis < 0.01 ) discard;
    vec2 c = gl_PointCoord - 0.5;
    c.y = -c.y;
    float cs = cos( vRot );
    float sn = sin( vRot );
    vec2 q = vec2( c.x * cs - c.y * sn, c.x * sn + c.y * cs );
    // Pointed leaf silhouette: wide in the middle, tapering to both tips.
    float taper = 1.0 - smoothstep( 0.24, 0.48, abs( q.x ) );
    float halfH = 0.17 * taper + 0.01;
    float leaf = 1.0 - smoothstep( halfH * 0.6, halfH, abs( q.y ) );
    leaf *= step( abs( q.x ), 0.48 );
    if ( leaf < 0.02 ) discard;
    float rib = ( 1.0 - smoothstep( 0.0, 0.035, abs( q.y ) ) ) * leaf;
    vec3 col = vColor * ( 0.7 + 0.4 * rib );
    gl_FragColor = vec4( col, leaf * vVis );
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function makeDriftLayer(scene, opts) {
  const rnd = mulberry32(opts.seed);
  const { count, area, minY, maxY, sizeMin, sizeMax } = opts;
  const positions = new Float32Array(count * 3);
  const phases = new Float32Array(count);
  const speeds = new Float32Array(count);
  const sizes = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const a = rnd() * Math.PI * 2;
    const r = 2 + Math.sqrt(rnd()) * area;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    positions[i * 3] = x;
    positions[i * 3 + 1] = terrainHeight(x, z) + minY + rnd() * (maxY - minY);
    positions[i * 3 + 2] = z;
    phases[i] = rnd() * Math.PI * 2;
    speeds[i] = 0.35 + rnd() * 0.9;
    sizes[i] = sizeMin + rnd() * (sizeMax - sizeMin);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
  geo.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      ...sharedUniforms(),
      uPixelRatio: { value: 1 },
      uDrift: { value: opts.drift },
      uPushRadius: { value: opts.pushRadius },
      uPushStrength: { value: opts.pushStrength },
      uColor: { value: new THREE.Color(opts.color) },
      uOpacity: { value: 0 },
      uBlink: { value: opts.blink ? 1 : 0 },
    },
    vertexShader: DRIFT_VERT,
    fragmentShader: DRIFT_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 7;
  scene.add(points);
  return { points, mat, kind: opts.blink ? 'blink' : 'day' };
}

// Every particle material shares the exact same wind uniform objects.
function sharedUniforms() {
  return {
    uTime: windUniforms.uTime,
    uWindDir: windUniforms.uWindDir,
    uWindBase: windUniforms.uWindBase,
    uGusts: windUniforms.uGusts,
    uGustCount: windUniforms.uGustCount,
    uPlayerPos: windUniforms.uPlayerPos,
  };
}

function makeLeafLayer(scene) {
  const rnd = mulberry32(8821);
  const count = 280;
  const wrap = 84;
  const positions = new Float32Array(count * 3);
  const phases = new Float32Array(count);
  const speeds = new Float32Array(count);
  const spins = new Float32Array(count);
  const colors = new Float32Array(count * 3);
  const palette = [
    [0.93, 0.72, 0.24],
    [0.86, 0.84, 0.32],
    [0.9, 0.48, 0.16],
    [0.36, 0.55, 0.2],
    [0.62, 0.3, 0.12],
    [0.8, 0.62, 0.2],
  ];
  for (let i = 0; i < count; i++) {
    const x = (rnd() - 0.5) * wrap;
    const z = (rnd() - 0.5) * wrap;
    positions[i * 3] = x;
    positions[i * 3 + 1] = terrainHeight(x, z) + 0.25 + rnd() * 3.4;
    positions[i * 3 + 2] = z;
    phases[i] = rnd() * Math.PI * 2;
    speeds[i] = 0.4 + rnd() * 0.9;
    spins[i] = 0.5 + rnd() * 1.2;
    const c = palette[Math.floor(rnd() * palette.length)];
    colors[i * 3] = c[0];
    colors[i * 3 + 1] = c[1];
    colors[i * 3 + 2] = c[2];
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
  geo.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));
  geo.setAttribute('aSpin', new THREE.BufferAttribute(spins, 1));
  geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      ...sharedUniforms(),
      uPixelRatio: { value: 1 },
      uLeafDrift: { value: new THREE.Vector2() },
      uWrap: { value: wrap },
    },
    vertexShader: LEAF_VERT,
    fragmentShader: LEAF_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.DoubleSide,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 7;
  scene.add(points);
  return { points, mat };
}

export function createParticles(scene) {
  const fireflies = makeDriftLayer(scene, {
    count: 110,
    seed: 5150,
    area: 30,
    minY: 0.45,
    maxY: 2.6,
    sizeMin: 0.55,
    sizeMax: 1.25,
    drift: 1.6,
    pushRadius: 2.4,
    pushStrength: 2.2,
    color: 0xd8f26a,
    blink: true,
  });

  const pollen = makeDriftLayer(scene, {
    count: 190,
    seed: 7331,
    area: 24,
    minY: 0.4,
    maxY: 4.4,
    sizeMin: 0.12,
    sizeMax: 0.34,
    drift: 1.3,
    pushRadius: 2.2,
    pushStrength: 1.8,
    color: 0xfff0c2,
    blink: false,
  });

  const leaves = makeLeafLayer(scene);

  let leafAccum = 0;

  function update(dt, time, night, rays, pixelRatio, windState) {
    const fOp = THREE.MathUtils.smoothstep(night, 0.25, 0.8);
    const pOp = (1 - THREE.MathUtils.smoothstep(night, 0.05, 0.5)) * (0.22 + rays * 0.28);

    fireflies.mat.uniforms.uOpacity.value = fOp * 0.95;
    fireflies.mat.uniforms.uPixelRatio.value = pixelRatio;
    fireflies.points.visible = fOp > 0.01;

    pollen.mat.uniforms.uOpacity.value = pOp;
    pollen.mat.uniforms.uPixelRatio.value = pixelRatio;
    pollen.points.visible = pOp > 0.01;

    // Accumulate how far the wind has carried the leaf layer this frame.
    const speed = (0.55 + windState.wind * 2.6) * dt;
    leafAccum += speed;
    if (leafAccum > 400) leafAccum -= 400;
    leaves.mat.uniforms.uLeafDrift.value.set(windState.dirX * leafAccum, windState.dirZ * leafAccum);
    leaves.mat.uniforms.uPixelRatio.value = pixelRatio;
    leaves.points.visible = true;
  }

  return {
    update,
    fireflies: fireflies.points,
    pollen: pollen.points,
    leaves: leaves.points,
  };
}
