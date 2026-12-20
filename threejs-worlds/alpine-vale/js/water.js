// Lake surface driven by the GPU shallow-water simulation, plus buoyant
// floaters (a weathered log and two ice floes) with real bobbing physics.
//
// The lake mesh is displaced in the vertex shader from the sim heightfield,
// gets its normal from the simulated slope plus layered procedural wind
// ripples, and is shaded with depth-based emerald absorption, fresnel sky
// reflection, sun glints, and shoreline + whitewater foam.
import * as THREE from 'three';
import { terrainHeight, terrainSlope, LAKE_LEVEL, WATER_RECT, LAKE, outflowStreamX } from './terrain.js';
import { worldToUv } from './watersim.js';
import { clamp, smoothstep, mulberry32 } from './util.js';

const LAKE_VERT = /* glsl */ `
  uniform sampler2D tState;
  uniform sampler2D tBed;
  uniform vec4 uRect;      // x0, z0, 1/width, 1/depth
  uniform vec2 uTexel;     // one sim cell in uv
  uniform float uLevel;
  uniform float uSimSize;
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vBed;
  varying float vH;

  float bedAt( vec2 uv ) { return texture2D( tBed, clamp( uv, 0.0, 1.0 ) ).r; }
  float hAt( vec2 uv ) { return texture2D( tState, clamp( uv, 0.0, 1.0 ) ).r; }

  void main() {
    vec4 wp = modelMatrix * vec4( position, 1.0 );
    vec2 uv = ( wp.xz - uRect.xy ) * uRect.zw;
    float bed = bedAt( uv );

    // Waves fade out on dry land so the sheet of water ends at the shoreline.
    float wet = smoothstep( 0.05, -0.25, bed );
    float h = hAt( uv ) * wet;
    wp.y = uLevel + h;

    // Normal from the simulated surface gradient (one cell either side).
    float cell = 1.0 / uSimSize;
    float hl = hAt( uv - vec2( cell, 0.0 ) );
    float hr = hAt( uv + vec2( cell, 0.0 ) );
    float hd = hAt( uv - vec2( 0.0, cell ) );
    float hu = hAt( uv + vec2( 0.0, cell ) );
    float dx = uRect.z / cell;          // metres per sim cell (x)
    float dz = uRect.w / cell;          // metres per sim cell (z)
    vec3 n = normalize( vec3( -( hr - hl ) * wet / dx, 1.0, -( hu - hd ) * wet / dz ) );

    vWorld = wp.xyz;
    vNormal = n;
    vUv = uv;
    vBed = bed;
    vH = h;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const LAKE_FRAG = /* glsl */ `
  uniform sampler2D tState;
  uniform sampler2D tBed;
  uniform vec4 uRect;
  uniform float uLevel;
  uniform float uTime;
  uniform float uWind;
  uniform vec2 uWindDir;
  uniform vec3 uCamPos;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSkyTop;
  uniform vec3 uSkyHorizon;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uNight;
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vBed;
  varying float vH;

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

  // Fine wind ripples layered on top of the simulated waves (analytic slopes).
  vec2 rippleSlope( vec2 p, vec2 windDir, float t ) {
    vec2 wd = normalize( windDir + vec2( 0.0001 ) );
    vec2 side = vec2( -wd.y, wd.x );
    vec2 g = vec2( 0.0 );
    float amp = ( 0.035 + 0.075 * uWind );
    // long swell
    float ph1 = dot( p, wd ) * 1.1 - t * 2.1;
    g += wd * cos( ph1 ) * amp * 1.1;
    // crossed wavelets
    float ph2 = dot( p, normalize( wd * 0.8 + side * 0.6 ) ) * 2.3 - t * 3.0 + 1.7;
    g += normalize( wd * 0.8 + side * 0.6 ) * cos( ph2 ) * amp * 2.3 * 0.55;
    float ph3 = dot( p, normalize( wd * 0.5 - side * 0.86 ) ) * 3.9 - t * 4.1 + 4.1;
    g += normalize( wd * 0.5 - side * 0.86 ) * cos( ph3 ) * amp * 3.9 * 0.32;
    // noisy chop
    vec2 q = p * 2.4 - wd * t * 1.3;
    float n1 = vnoise( q );
    float n2 = vnoise( q + vec2( 0.35, 0.0 ) );
    float n3 = vnoise( q + vec2( 0.0, 0.35 ) );
    g += vec2( n2 - n1, n3 - n1 ) * amp * 3.2;
    return g;
  }

  void main() {
    float bed = vBed;
    // Soft wet shoreline: fade the sheet out where the ground rises past the surface.
    float shore = smoothstep( 0.06, -0.06, bed );
    if ( shore <= 0.002 ) discard;

    float depth = max( 0.0, uLevel - bed );
    vec3 V = normalize( uCamPos - vWorld );
    float dist = length( uCamPos - vWorld );

    // --- normal: sim slope + wind ripples (ripples fade with distance to avoid aliasing)
    vec2 rip = rippleSlope( vWorld.xz, uWindDir, uTime ) * mix( 0.35, 1.0, smoothstep( 8.0, 38.0, depth ) ) * ( 1.0 - smoothstep( 55.0, 140.0, dist ) * 0.7 );
    vec3 N = normalize( vNormal + vec3( -rip.x, 0.0, -rip.y ) );

    float NdotV = max( dot( N, V ), 0.0 );
    // Softened Fresnel: the tarn keeps its emerald body colour from the valley rim
    // instead of turning into a flat mirror of the sky at grazing angles.
    float fresnel = 0.02 + 0.7 * pow( 1.0 - NdotV, 4.5 );

    // --- reflection: procedural alpine sky gradient + sun glow
    vec3 R = reflect( -V, N );
    float up = clamp( R.y, 0.0, 1.0 );
    vec3 skyRefl = mix( uSkyHorizon, uSkyTop, pow( up, 0.7 ) ) * 0.9;
    // Snowy peaks around the horizon lend a bright band low in the reflection.
    float peaks = smoothstep( 0.22, 0.0, up ) * 0.35;
    skyRefl = mix( skyRefl, uSkyHorizon * 1.25 + vec3( 0.08, 0.1, 0.12 ), peaks );
    // Sun reflection: a tight bright disc plus a glow lobe on the rippled normal.
    float sunSpec = pow( max( dot( R, uSunDir ), 0.0 ), 420.0 );
    float sunGlow = pow( max( dot( R, uSunDir ), 0.0 ), 18.0 );
    vec3 spec = uSunColor * ( sunSpec * 9.0 + sunGlow * 0.55 ) * ( 1.0 - uNight * 0.9 );
    // Moon glint at night: same path, cooler and dimmer.
    vec3 nightSpec = uSunColor * pow( max( dot( R, uSunDir ), 0.0 ), 160.0 ) * 1.6 * uNight;

    // --- body colour: clear emerald shallows sinking to deep glacial blue
    vec3 shallow = vec3( 0.07, 0.36, 0.25 );
    vec3 mid = vec3( 0.025, 0.24, 0.18 );
    vec3 deep = vec3( 0.008, 0.075, 0.085 );
    float absorb = 1.0 - exp( -depth * 0.42 );
    vec3 body = mix( shallow, mid, smoothstep( 0.0, 0.45, absorb ) );
    body = mix( body, deep, smoothstep( 0.35, 1.0, absorb ) );
    // Light reaching the water body: ambient sky + a little transmitted sun.
    // Daylight is nearly neutral: a little sky blue, mostly horizon light and
    // sun, so the emerald body colour isn't washed out into azure.
    vec3 lightIn = uSkyTop * 0.16 + uSkyHorizon * 0.46 + uSunColor * ( 0.14 + 0.4 * max( uSunDir.y, 0.0 ) );
    lightIn *= 1.0 - uNight * 0.62;
    vec3 bodyLit = body * lightIn * 2.05;
    // Subsurface glow where thin waves are back-lit.
    float sss = pow( max( dot( V, -uSunDir + N * 0.6 ), 0.0 ), 3.0 ) * ( 1.0 - absorb ) * 0.5;
    bodyLit += vec3( 0.05, 0.22, 0.16 ) * uSunColor * sss * ( 1.0 - uNight * 0.85 );

    // --- foam: sim foam memory + shore band, broken up by animated noise
    vec4 st = texture2D( tState, clamp( vUv, 0.0, 1.0 ) );
    float foamField = st.b;
    float n = vnoise( vWorld.xz * 1.9 + vec2( uTime * 0.35, -uTime * 0.27 ) );
    float n2 = vnoise( vWorld.xz * 5.2 - vec2( uTime * 0.5, uTime * 0.4 ) );
    float foam = smoothstep( 0.42, 0.85, foamField + ( n - 0.5 ) * 0.35 );
    // Lapping shoreline foam: thin band of white lace at the water's edge.
    float lap = 0.5 + 0.5 * sin( uTime * 1.25 + vWorld.x * 0.35 + vWorld.z * 0.28 + n * 5.0 );
    float shoreline = smoothstep( 0.42, 0.03, depth ) * ( 0.45 + 0.55 * lap );
    shoreline *= smoothstep( 0.25, 0.62, n2 + depth * 0.6 );
    float foamAmt = clamp( max( foam, shoreline * 0.85 ) * shore, 0.0, 1.0 );
    vec3 foamCol = ( uSkyTop * 0.5 + vec3( 0.55 ) * ( 0.35 + 0.65 * max( uSunDir.y, 0.0 ) ) + uSunColor * 0.22 ) * ( 1.0 - uNight * 0.65 );

    // --- combine
    vec3 col = mix( bodyLit, skyRefl, fresnel );
    col += spec + nightSpec;
    col = mix( col, foamCol, foamAmt * 0.92 );

    // --- distance fog to blend into the valley haze
    float fogF = 1.0 - exp( -uFogDensity * uFogDensity * dist * dist );
    col = mix( col, uFogColor, clamp( fogF, 0.0, 1.0 ) );

    float alpha = clamp( shore * ( 0.42 + 0.58 * absorb ) + fresnel * 0.35 + foamAmt * 0.7, 0.0, 1.0 );
    alpha = max( alpha, shore * 0.35 );
    gl_FragColor = vec4( col, clamp( alpha, 0.0, 1.0 ) );
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// ---------------------------------------------------------------------------
// Floaters
// ---------------------------------------------------------------------------

function makeLogMesh() {
  const g = new THREE.Group();
  const bark = new THREE.MeshLambertMaterial({ color: 0x5a4534 });
  const wood = new THREE.MeshLambertMaterial({ color: 0xa9835a });
  const rnd = mulberry32(77);
  const len = 3.4;
  const r0 = 0.3;
  const r1 = 0.24;
  const segs = 10;
  const rings = 7;
  const geo = new THREE.CylinderGeometry(r1, r0, len, segs, rings, true);
  geo.rotateZ(Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const k = 1 + 0.07 * Math.sin(x * 3.1 + y * 4.0) + 0.05 * Math.sin(z * 6.0 + x * 2.2);
    const bend = 0.06 * Math.sin((x / len) * Math.PI);
    pos.setXYZ(i, x, y * k + bend, z * k);
  }
  geo.computeVertexNormals();
  const body = new THREE.Mesh(geo, bark);
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);
  // Cut ends with lighter heartwood rings.
  for (const s of [-1, 1]) {
    const end = new THREE.Mesh(new THREE.CircleGeometry(s > 0 ? r1 : r0, segs), wood);
    end.rotation.y = (s * Math.PI) / 2;
    end.position.x = s * (len / 2);
    g.add(end);
  }
  // A couple of broken branch stubs.
  for (let i = 0; i < 3; i++) {
    const stub = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.07, 0.5 + rnd() * 0.35, 5), bark);
    stub.position.set((rnd() - 0.5) * len * 0.7, 0.18 + rnd() * 0.1, (rnd() - 0.5) * 0.2);
    stub.rotation.set(rnd() * 0.8 - 0.4, rnd() * 3, rnd() * 1.2 - 0.6 + Math.PI / 2);
    stub.castShadow = true;
    g.add(stub);
  }
  return g;
}

function makeIceMesh(seed, size) {
  const rnd = mulberry32(seed);
  const parts = [];
  const chunks = 2 + Math.floor(rnd() * 2);
  for (let i = 0; i < chunks; i++) {
    const g = new THREE.IcosahedronGeometry(1, 1); // already non-indexed
    const pos = g.attributes.position;
    const sx = (i === 0 ? 1 : 0.5 + rnd() * 0.3) * size;
    const sz = sx * (0.7 + rnd() * 0.4);
    const sy = size * (0.2 + rnd() * 0.1);
    const ox = i === 0 ? 0 : (rnd() - 0.5) * size * 1.6;
    const oz = i === 0 ? 0 : (rnd() - 0.5) * size * 1.4;
    for (let v = 0; v < pos.count; v++) {
      const nx = pos.getX(v), ny = pos.getY(v), nz = pos.getZ(v);
      const k = 1 + 0.18 * Math.sin(nx * 3.3 + i * 2.1 + seed) * Math.cos(nz * 2.9 + seed);
      const flat = ny > 0.2 ? 0.55 : 1.0;
      pos.setXYZ(v, nx * sx * k + ox, ny * sy * k * flat, nz * sz * k + oz);
    }
    g.computeVertexNormals();
    // Vertex colours: bright white top, glacial blue sides and underside.
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    for (let v = 0; v < pos.count; v++) {
      const t = clamp(pos.getY(v) / sy + 0.4, 0, 1);
      c.setRGB(0.62 + 0.3 * t, 0.76 + 0.2 * t, 0.86 + 0.12 * t);
      colors[v * 3] = c.r;
      colors[v * 3 + 1] = c.g;
      colors[v * 3 + 2] = c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    parts.push(g);
  }
  // Merge manually with BufferGeometryUtils-free concat (small geometries).
  let total = 0;
  for (const p of parts) total += p.attributes.position.count;
  const position = new Float32Array(total * 3);
  const normal = new Float32Array(total * 3);
  const color = new Float32Array(total * 3);
  let o = 0;
  for (const p of parts) {
    position.set(p.attributes.position.array, o * 3);
    normal.set(p.attributes.normal.array, o * 3);
    color.set(p.attributes.color.array, o * 3);
    o += p.attributes.position.count;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(color, 3));
  geo.computeBoundingSphere();
  return geo;
}

export function createWater(scene, renderer, sim) {
  // ---------------- lake surface ----------------
  const W = WATER_RECT.x1 - WATER_RECT.x0;
  const D = WATER_RECT.z1 - WATER_RECT.z0;
  const geo = new THREE.PlaneGeometry(W, D, 128, 124);
  geo.rotateX(-Math.PI / 2);
  geo.translate((WATER_RECT.x0 + WATER_RECT.x1) / 2, 0, (WATER_RECT.z0 + WATER_RECT.z1) / 2);
  geo.computeBoundingSphere();

  const uniforms = {
    tState: { value: sim.stateTex },
    tBed: { value: sim.bedTex },
    uRect: { value: new THREE.Vector4(WATER_RECT.x0, WATER_RECT.z0, 1 / W, 1 / D) },
    uTexel: { value: new THREE.Vector2(1 / sim.size, 1 / sim.size) },
    uLevel: { value: LAKE_LEVEL },
    uSimSize: { value: sim.size },
    uTime: { value: 0 },
    uWind: { value: 0.3 },
    uWindDir: { value: new THREE.Vector2(0.7, -0.4) },
    uCamPos: { value: new THREE.Vector3() },
    uSunDir: { value: new THREE.Vector3(0.4, 0.5, -0.6) },
    uSunColor: { value: new THREE.Color(1, 1, 1) },
    uSkyTop: { value: new THREE.Color(0.2, 0.4, 0.8) },
    uSkyHorizon: { value: new THREE.Color(0.7, 0.8, 0.9) },
    uFogColor: { value: new THREE.Color(0.7, 0.8, 0.9) },
    uFogDensity: { value: 0.006 },
    uNight: { value: 0 },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: LAKE_VERT,
    fragmentShader: LAKE_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  });

  const mesh = new THREE.Mesh(geo, material);
  mesh.name = 'lake';
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  scene.add(mesh);

  // ---------------- floaters ----------------
  const root = new THREE.Group();
  root.name = 'floaters';
  scene.add(root);

  const logMesh = makeLogMesh();
  logMesh.rotation.y = 0.6;
  root.add(logMesh);

  const iceMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const iceA = new THREE.Mesh(makeIceMesh(301, 1.25), iceMat);
  const iceB = new THREE.Mesh(makeIceMesh(517, 0.85), iceMat);
  iceA.castShadow = iceB.castShadow = true;
  root.add(iceA, iceB);

  // Physics state. `r` is the radius used for probes and collisions.
  const floaters = [
    { mesh: logMesh, kind: 'log', x: -9, z: -6, y: 0, vy: 0, vx: 0, vz: 0, r: 1.25, yaw: 0.6, pitch: 0, roll: 0, mass: 1.6, draft: 0.02, seed: 1.3 },
    { mesh: iceA, kind: 'ice', x: 8.5, z: -12, y: 0, vy: 0, vx: 0, vz: 0, r: 1.0, yaw: 0.2, pitch: 0, roll: 0, mass: 0.9, draft: 0.05, seed: 2.7 },
    { mesh: iceB, kind: 'ice', x: 4, z: 6.5, y: 0, vy: 0, vx: 0, vz: 0, r: 0.72, yaw: 1.9, pitch: 0, roll: 0, mass: 0.6, draft: 0.04, seed: 4.1 },
  ];

  const probePts = [{ x: 0, z: 0 }, { x: 0, z: 0 }, { x: 0, z: 0 }];
  const prevPos = floaters.map((f) => ({ x: f.x, z: f.z }));
  let sampleClock = 0;

  function updateFloaters(dt, time, wind, onWake) {
    for (let i = 0; i < floaters.length; i++) {
      const f = floaters[i];
      // probe the simulated surface at the centre and two r-offsets
      probePts[0].x = f.x;
      probePts[0].z = f.z;
      probePts[1].x = f.x + f.r;
      probePts[1].z = f.z;
      probePts[2].x = f.x;
      probePts[2].z = f.z + f.r;
      const hs = sim.sampleHeights(probePts);
      const h0 = hs[0];
      const sx = (hs[1] - h0) / f.r;
      const sz = (hs[2] - h0) / f.r;

      // --- buoyancy: a damped spring toward the water surface + gravity feel
      const surfaceY = LAKE_LEVEL + h0 + f.draft;
      const targetY = surfaceY + (f.kind === 'log' ? 0.08 : 0.02);
      // Vertical dynamics: stiffness depends on waterplane area / mass.
      const k = f.kind === 'log' ? 34 : 46;
      const c = f.kind === 'log' ? 4.2 : 5.2;
      const sub = Math.min(dt, 0.05);
      const stepsN = 2;
      for (let s = 0; s < stepsN; s++) {
        const h = sub / stepsN;
        const ay = (targetY - f.y) * k - f.vy * c;
        f.vy += ay * h;
        f.y += f.vy * h;
      }

      // --- tilt from the surface slope (pitch = rotation about local X)
      const tiltGain = f.kind === 'log' ? 1.35 : 1.15;
      const wantPitch = Math.atan(sz) * tiltGain;
      const wantRoll = -Math.atan(sx) * tiltGain;
      const tiltK = 9;
      f.pitch += (wantPitch - f.pitch) * Math.min(1, tiltK * dt);
      f.roll += (wantRoll - f.roll) * Math.min(1, tiltK * dt);

      // --- horizontal drift: wind push + drag + the slope of the surface
      const wx = wind.dirX * wind.wind * (f.kind === 'log' ? 0.5 : 0.85);
      const wz = wind.dirZ * wind.wind * (f.kind === 'log' ? 0.5 : 0.85);
      f.vx += (wx - f.vx) * 0.35 * dt;
      f.vz += (wz - f.vz) * 0.35 * dt;
      // Surface tilt pushes floaters downhill (away from wave crests).
      f.vx -= sx * 1.6 * dt;
      f.vz -= sz * 1.6 * dt;
      // Yaw slowly turns with the wind and the surface shear.
      f.yaw += (f.kind === 'log' ? 0.05 : 0.11) * Math.sin(time * 0.13 + f.seed) * dt + (sz * 0.1 - sx * 0.1) * dt;

      let nx = f.x + f.vx * dt;
      let nz = f.z + f.vz * dt;

      // --- shore collision: keep floaters in water deep enough to swim
      const bedAt = terrainHeight(nx, nz);
      const lakeE = Math.hypot((nx - LAKE.x) / LAKE.rx, (nz - LAKE.z) / LAKE.rz);
      const tooShallow = bedAt > -0.45;
      // Stay out of the outflow river mouth and the cliff base.
      const inOutflow = nz > 17.2 && Math.abs(nx - outflowStreamX(nz)) < 4.2;
      if (tooShallow || lakeE > 0.93 || inOutflow) {
        // Push back along the terrain gradient (downhill = toward deeper water).
        const e = 0.6;
        const gx = terrainHeight(nx + e, nz) - terrainHeight(nx - e, nz);
        const gz = terrainHeight(nx, nz + e) - terrainHeight(nx, nz - e);
        let px = -gx;
        let pz = -gz;
        if (lakeE > 0.93 || inOutflow) {
          // Bias toward the lake centre as well.
          px += (LAKE.x - nx) * 0.4;
          pz += (LAKE.z - nz) * 0.4;
        }
        const pl = Math.hypot(px, pz) || 1;
        nx = f.x + (px / pl) * 0.03;
        nz = f.z + (pz / pl) * 0.03;
        f.vx *= 0.4;
        f.vz *= 0.4;
      }
      // Clamp to the simulation rectangle with a margin.
      nx = clamp(nx, WATER_RECT.x0 + 4, WATER_RECT.x1 - 4);
      nz = clamp(nz, WATER_RECT.z0 + 4, WATER_RECT.z1 - 4);
      f.x = nx;
      f.z = nz;

      // Wakes: fast-moving floaters disturb the water simulation.
      f.wakeAcc = (f.wakeAcc || 0) + Math.hypot(f.vx, f.vz) * dt;
      if (f.wakeAcc > 1.1 && onWake) {
        f.wakeAcc = 0;
        onWake(f);
      }

      // Apply transform.
      f.y = Math.max(f.y, LAKE_LEVEL - 0.25);
      f.mesh.position.set(f.x, f.y, f.z);
      f.mesh.rotation.set(0, 0, 0);
      f.mesh.rotation.order = 'YXZ';
      f.mesh.rotation.y = f.yaw;
      f.mesh.rotation.x = f.kind === 'log' ? f.pitch * 0.9 : f.pitch * 0.7;
      f.mesh.rotation.z = f.kind === 'log' ? f.roll * 0.9 : f.roll * 0.7;
    }
    sampleClock = time;
  }

  /** Radial impulse on nearby floaters (from a dropped stone or an ice crack). */
  function impulseAt(x, z, strength = 1) {
    for (const f of floaters) {
      const dx = f.x - x;
      const dz = f.z - z;
      const d = Math.hypot(dx, dz);
      const reach = 5.5;
      if (d > reach) continue;
      const k = (1 - d / reach) * strength;
      if (d > 1e-3) {
        f.vx += (dx / d) * k * 1.7;
        f.vz += (dz / d) * k * 1.7;
      }
      f.vy += k * 1.15;
      f.pitch += (Math.random() - 0.5) * k * 0.25;
      f.roll += (Math.random() - 0.5) * k * 0.25;
    }
  }

  // ---------------- per-frame sync ----------------
  function update(dt, time, wind, sky, camera, onWake) {
    uniforms.tState.value = sim.stateTex;
    uniforms.uSimSize.value = sim.size;
    uniforms.uTexel.value.set(1 / sim.size, 1 / sim.size);
    uniforms.uTime.value = time;
    uniforms.uWind.value = wind.wind;
    uniforms.uWindDir.value.set(wind.dirX, wind.dirZ);
    uniforms.uCamPos.value.copy(camera.position);
    if (sky) {
      uniforms.uSunDir.value.copy(sky.sunDir);
      uniforms.uSunColor.value.copy(sky.sunColor);
      uniforms.uSkyTop.value.copy(sky.topColor);
      uniforms.uSkyHorizon.value.copy(sky.horizonColor);
      uniforms.uFogColor.value.copy(sky.fogColor);
      uniforms.uFogDensity.value = sky.fogDensity;
      uniforms.uNight.value = sky.night;
    }
    updateFloaters(dt, time, wind, onWake);
  }

  return { mesh, material, uniforms, floaters, update, impulseAt };
}
