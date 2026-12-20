// Sky dome, sun sprite and the time-of-day lighting palette.
// One slider (0 dawn -> 1 night) drives the sun direction, colours, fog and exposure.
import * as THREE from 'three';
import { sampleStops, sampleColorStops, clamp } from './util.js';
import { makeGlowTexture } from './textures.js';
import { WORLD } from './terrain.js';

const SKY_RADIUS = 520;

// Keyframes along the time-of-day slider. Colours are CSS hex (converted to linear by THREE.Color).
const RAW = [
  { t: 0.0, el: 3, top: '#31406f', horizon: '#f6a56b', fog: '#c98f7a', sun: '#ffb070', sunI: 2.3, hemiSky: '#8391c4', hemiGround: '#4b3b2a', hemiI: 0.62, exposure: 1.02, fogD: 0.0125, rays: 0.85, night: 0.0 },
  { t: 0.18, el: 24, top: '#3f73b8', horizon: '#e6d3b8', fog: '#adc3bb', sun: '#ffe6c0', sunI: 3.3, hemiSky: '#a9c4e6', hemiGround: '#4c5a35', hemiI: 0.78, exposure: 1.05, fogD: 0.0085, rays: 0.4, night: 0.0 },
  { t: 0.46, el: 56, top: '#2e6bc5', horizon: '#bcd8ee', fog: '#9dbdcc', sun: '#fff6e6', sunI: 3.9, hemiSky: '#b7d2f2', hemiGround: '#4f6139', hemiI: 0.92, exposure: 1.0, fogD: 0.0065, rays: 0.15, night: 0.0 },
  { t: 0.66, el: 22, top: '#3c60a3', horizon: '#f7c88c', fog: '#d8ad86', sun: '#ffd08a', sunI: 3.5, hemiSky: '#b8a9cf', hemiGround: '#56432b', hemiI: 0.68, exposure: 1.04, fogD: 0.0085, rays: 0.7, night: 0.0 },
  { t: 0.80, el: 8, top: '#33447f', horizon: '#ff9a5c', fog: '#cf8a6a', sun: '#ff9a4d', sunI: 3.0, hemiSky: '#c39ab4', hemiGround: '#5a4230', hemiI: 0.8, exposure: 1.1, fogD: 0.0105, rays: 1.0, night: 0.05 },
  { t: 0.9, el: -2, top: '#1d2350', horizon: '#c25a5a', fog: '#6a4a5c', sun: '#ff6f4d', sunI: 1.7, hemiSky: '#7a78b4', hemiGround: '#32292a', hemiI: 0.55, exposure: 1.06, fogD: 0.012, rays: 0.35, night: 0.45 },
  { t: 1.0, el: -16, top: '#060b1c', horizon: '#16284a', fog: '#101c34', sun: '#a9c2ff', sunI: 1.7, hemiSky: '#415e9f', hemiGround: '#1c2536', hemiI: 0.85, exposure: 1.3, fogD: 0.013, rays: 0.0, night: 1.0 },
];

const STOPS = RAW.map((s) => ({
  ...s,
  top: new THREE.Color(s.top),
  horizon: new THREE.Color(s.horizon),
  fog: new THREE.Color(s.fog),
  sun: new THREE.Color(s.sun),
  hemiSky: new THREE.Color(s.hemiSky),
  hemiGround: new THREE.Color(s.hemiGround),
}));

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uTop;
  uniform vec3 uHorizon;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform float uNight;
  uniform float uTime;
  varying vec3 vDir;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  void main() {
    vec3 dir = normalize(vDir);
    float h = dir.y;
    float up = clamp(h, 0.0, 1.0);
    vec3 col = mix(uHorizon, uTop, pow(up, 0.5));

    float sd = max(dot(dir, normalize(uSunDir)), 0.0);
    col += uSunColor * (pow(sd, 1600.0) * 9.0 + pow(sd, 90.0) * 0.55 + pow(sd, 6.0) * 0.16);
    col += uHorizon * pow(sd, 3.0) * 0.28;

    // Haze band on the horizon.
    col += uHorizon * exp(-abs(h) * 10.0) * 0.22;

    // Stars appear as night falls.
    if (uNight > 0.01 && h > 0.015) {
      vec2 g = vec2(atan(dir.z, dir.x) * 55.0, h * 95.0);
      vec2 cell = floor(g);
      vec2 f = fract(g) - 0.5;
      float rnd = hash21(cell);
      vec2 off = vec2(hash21(cell + 3.7), hash21(cell + 9.1)) - 0.5;
      float d = length(f - off * 0.72);
      float twinkle = 0.65 + 0.35 * sin(uTime * (1.0 + rnd * 2.5) + rnd * 41.0);
      float star = smoothstep(0.075, 0.0, d) * step(0.74, rnd) * twinkle;
      col += vec3(0.82, 0.9, 1.0) * star * uNight * 1.7;
      // Faint moon glow high in the sky.
      vec3 moonDir = normalize(vec3(-0.35, 0.55, -0.75));
      float md = max(dot(dir, moonDir), 0.0);
      col += vec3(0.55, 0.66, 0.95) * (pow(md, 900.0) * 3.0 + pow(md, 30.0) * 0.12) * uNight;
    }

    // Below the horizon, fade to a dark ground haze instead of a hard seam.
    col = mix(col, uHorizon * 0.35, smoothstep(0.0, -0.25, h));

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function createSky(scene, renderer, camera) {
  const sunDir = new THREE.Vector3();
  const tmpColor = new THREE.Color();
  const state = {
    sunDir,
    night: 0,
    rays: 0.5,
    sunColor: new THREE.Color(),
    sunIntensity: 3,
  };

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTop: { value: new THREE.Color() },
      uHorizon: { value: new THREE.Color() },
      uSunColor: { value: new THREE.Color() },
      uSunDir: { value: sunDir },
      uNight: { value: 0 },
      uTime: { value: 0 },
    },
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });

  const dome = new THREE.Mesh(new THREE.SphereGeometry(SKY_RADIUS, 32, 16), material);
  dome.frustumCulled = false;
  dome.matrixAutoUpdate = false;
  dome.renderOrder = -10;
  scene.add(dome);

  const glowTex = makeGlowTexture();
  const spriteMat = new THREE.SpriteMaterial({
    map: glowTex,
    color: 0xffffff,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    transparent: true,
    fog: false,
    opacity: 0.9,
  });
  const sunSprite = new THREE.Sprite(spriteMat);
  sunSprite.scale.setScalar(150);
  sunSprite.renderOrder = 5;
  scene.add(sunSprite);

  // Lighting rig.
  const sunLight = new THREE.DirectionalLight(0xffffff, 3);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024);
  const sc = sunLight.shadow.camera;
  sc.left = -WORLD.shadowRadius;
  sc.right = WORLD.shadowRadius;
  sc.top = WORLD.shadowRadius;
  sc.bottom = -WORLD.shadowRadius;
  sc.near = 5;
  sc.far = 200;
  sc.updateProjectionMatrix();
  sunLight.shadow.bias = -0.0006;
  sunLight.shadow.normalBias = 0.04;
  sunLight.shadow.intensity = 0.86;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const hemiLight = new THREE.HemisphereLight(0xa9c4e6, 0x4c5a35, 0.78);
  scene.add(hemiLight);

  scene.fog = new THREE.FogExp2(0xadc3bb, 0.0085);
  scene.background = new THREE.Color(0xadc3bb);

  function applyTime(t, time) {
    t = clamp(t, 0, 1);
    const elDeg = sampleStops(STOPS, t, 'el');
    const el = THREE.MathUtils.degToRad(elDeg);
    const az = WORLD.sunAzimuth;
    sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();

    sampleColorStops(STOPS, t, 'top', tmpColor);
    material.uniforms.uTop.value.copy(tmpColor);
    sampleColorStops(STOPS, t, 'horizon', tmpColor);
    material.uniforms.uHorizon.value.copy(tmpColor);
    sampleColorStops(STOPS, t, 'sun', state.sunColor);
    material.uniforms.uSunColor.value.copy(state.sunColor);
    material.uniforms.uSunDir.value.copy(sunDir);
    state.night = sampleStops(STOPS, t, 'night');
    material.uniforms.uNight.value = state.night;
    material.uniforms.uTime.value = time;

    state.rays = sampleStops(STOPS, t, 'rays');
    // Above the horizon the key light is the sun; below it, a dim blue moon key.
    state.sunIntensity = sampleStops(STOPS, t, 'sunI');
    sunLight.color.copy(state.sunColor);
    sunLight.intensity = state.sunIntensity;
    sunLight.position.copy(sunDir).multiplyScalar(95);
    sunLight.target.position.set(0, 0, 0);
    sunLight.target.updateMatrixWorld();

    sampleColorStops(STOPS, t, 'hemiSky', hemiLight.color);
    sampleColorStops(STOPS, t, 'hemiGround', hemiLight.groundColor);
    hemiLight.intensity = sampleStops(STOPS, t, 'hemiI');

    sampleColorStops(STOPS, t, 'fog', scene.fog.color);
    scene.fog.density = sampleStops(STOPS, t, 'fogD');
    scene.background.copy(scene.fog.color);
    renderer.toneMappingExposure = sampleStops(STOPS, t, 'exposure');

    // Sun sprite hides once the sun drops under the horizon.
    const visible = elDeg > -3;
    sunSprite.visible = visible;
    spriteMat.color.copy(state.sunColor);
    spriteMat.opacity = clamp(0.85 * (1 - Math.max(0, state.night - 0.5) * 1.6), 0, 1);
  }

  function follow(cam) {
    dome.position.copy(cam.position);
    dome.updateMatrix();
    sunSprite.position.copy(cam.position).addScaledVector(sunDir, 460);
  }

  return { applyTime, follow, state, sunLight, hemiLight, material, sunSprite };
}
