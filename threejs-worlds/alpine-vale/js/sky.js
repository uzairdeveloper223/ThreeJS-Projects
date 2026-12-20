// Alpine sky dome, sun/moon, drifting clouds and the time-of-day lighting palette.
// One slider (0 dawn -> 1 midnight) drives sun direction, colours, fog, cloud
// cover and exposure. The low dawn and golden-hour suns sit over the northern
// peaks, so the god-ray pass has something dramatic to work with.
import * as THREE from 'three';
import { sampleStops, sampleColorStops, clamp } from './util.js';
import { makeGlowTexture } from './textures.js';

const SKY_RADIUS = 640;
const MOON_AZ = 332;
const MOON_EL = 36;

// az: compass-like azimuth in degrees (90 = east, 180 = south, 270 = west).
const RAW = [
  { t: 0.0, el: 4, az: 72, top: '#2d4a80', horizon: '#f8b47c', fog: '#c9a294', sun: '#ffb877', sunI: 2.2, hemiSky: '#93a6d0', hemiGround: '#4a4740', hemiI: 0.64, exposure: 1.02, fogD: 0.0052, rays: 0.92, night: 0.04, cloud: 0.5 },
  { t: 0.16, el: 25, az: 116, top: '#2f70c0', horizon: '#d3e4f0', fog: '#b2cbdb', sun: '#fff0d8', sunI: 3.3, hemiSky: '#b0cdea', hemiGround: '#5a5e56', hemiI: 0.82, exposure: 1.02, fogD: 0.0034, rays: 0.34, night: 0.0, cloud: 0.42 },
  { t: 0.42, el: 58, az: 180, top: '#1d62c8', horizon: '#b7d8f2', fog: '#a6c6da', sun: '#fffaf0', sunI: 3.9, hemiSky: '#bcd8f5', hemiGround: '#666a60', hemiI: 0.95, exposure: 0.98, fogD: 0.0024, rays: 0.12, night: 0.0, cloud: 0.36 },
  { t: 0.6, el: 32, az: 226, top: '#2c6abc', horizon: '#d6e4e6', fog: '#b4cacc', sun: '#fff0d4', sunI: 3.4, hemiSky: '#b6d0ec', hemiGround: '#5e6058', hemiI: 0.84, exposure: 1.0, fogD: 0.003, rays: 0.36, night: 0.0, cloud: 0.38 },
  { t: 0.78, el: 9, az: 286, top: '#3b5a9e', horizon: '#f9c68a', fog: '#dcb694', sun: '#ffc078', sunI: 3.1, hemiSky: '#c6b3c8', hemiGround: '#5d5044', hemiI: 0.8, exposure: 1.06, fogD: 0.0042, rays: 0.96, night: 0.03, cloud: 0.5 },
  { t: 0.88, el: -3, az: 298, top: '#1d2856', horizon: '#d2705f', fog: '#77606e', sun: '#ff8058', sunI: 1.5, hemiSky: '#7a80b8', hemiGround: '#3a3436', hemiI: 0.56, exposure: 1.05, fogD: 0.0054, rays: 0.42, night: 0.42, cloud: 0.42 },
  { t: 1.0, el: -18, az: 310, top: '#050a1c', horizon: '#132544', fog: '#0f1c34', sun: '#aac4ff', sunI: 1.45, hemiSky: '#3f5c9c', hemiGround: '#1c2434', hemiI: 0.84, exposure: 1.28, fogD: 0.006, rays: 0.0, night: 1.0, cloud: 0.32 },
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
  uniform float uCloud;
  uniform float uCover;
  varying vec3 vDir;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
               mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float a = 0.5;
    float s = 0.0;
    for (int i = 0; i < 5; i++) {
      s += a * vnoise(p);
      p = p * 2.02 + vec2(13.1, 7.7);
      a *= 0.5;
    }
    return s;
  }

  void main() {
    vec3 dir = normalize(vDir);
    float h = dir.y;
    float up = clamp(h, 0.0, 1.0);
    vec3 col = mix(uHorizon, uTop, pow(up, 0.48));

    vec3 sd3 = normalize(uSunDir);
    float sd = max(dot(dir, sd3), 0.0);
    // Sun / moon disc, tight glow and wide forward-scatter lobe.
    col += uSunColor * (pow(sd, 2200.0) * 11.0 + pow(sd, 110.0) * 0.55 + pow(sd, 7.0) * 0.14);
    col += uHorizon * pow(sd, 3.0) * 0.26;
    // Bright haze band on the horizon.
    col += uHorizon * exp(-abs(h) * 11.0) * 0.2;

    // ---------------- clouds ----------------
    if (h > 0.0) {
      vec2 cp = dir.xz / (h + 0.16) * 1.15;
      vec2 flow = vec2(uTime * 0.006, -uTime * 0.0035);
      float base = fbm(cp * 1.25 + flow);
      float detail = fbm(cp * 3.3 - flow * 2.3 + 5.1);
      float n = base * 0.72 + detail * 0.28;
      // Cumulus patches with wispy edges.
      float th = mix(0.72, 0.46, uCover);
      float cloud = smoothstep(th, th + 0.2, n);
      // Fade the deck out at the horizon and straight overhead.
      cloud *= smoothstep(0.02, 0.16, h) * (1.0 - smoothstep(0.82, 1.0, h) * 0.45);
      // Light the cloud from the sun side: silver lining toward the sun, grey bases away.
      float lit = 0.55 + 0.45 * pow(sd, 2.2);
      float thick = smoothstep(th + 0.08, th + 0.34, n);
      vec3 cloudCol = mix(uHorizon * 1.06 + uSunColor * 0.32, uTop * 0.72 + uHorizon * 0.3, thick * 0.75);
      cloudCol += uSunColor * pow(sd, 14.0) * 0.7 * (1.0 - thick * 0.5);
      cloudCol *= (0.48 + 0.6 * lit) * (1.0 - uNight * 0.72);
      col = mix(col, cloudCol, cloud * 0.88 * uCloud);
    }

    // ---------------- stars & moon dust at night ----------------
    if (uNight > 0.01 && h > 0.015) {
      vec2 g = vec2(atan(dir.z, dir.x) * 60.0, h * 105.0);
      vec2 cell = floor(g);
      vec2 f = fract(g) - 0.5;
      float rnd = hash21(cell);
      vec2 off = vec2(hash21(cell + 3.7), hash21(cell + 9.1)) - 0.5;
      float d = length(f - off * 0.72);
      float twinkle = 0.65 + 0.35 * sin(uTime * (1.0 + rnd * 2.5) + rnd * 41.0);
      float star = smoothstep(0.07, 0.0, d) * step(0.755, rnd) * twinkle;
      col += vec3(0.82, 0.9, 1.0) * star * uNight * 1.8;
      // A faint milky band.
      float band = exp(-pow((dir.x * 0.5 + dir.y * 0.8 - 0.45) * 4.0, 2.0));
      col += vec3(0.16, 0.2, 0.34) * band * uNight * 0.35;
    }

    // Below the horizon fade into ground haze.
    col = mix(col, uHorizon * 0.35, smoothstep(0.0, -0.25, h));

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function createSky(scene, renderer) {
  const sunDir = new THREE.Vector3();
  const sunColor = new THREE.Color(1, 1, 1);
  const topColor = new THREE.Color();
  const horizonColor = new THREE.Color();
  const fogColor = new THREE.Color();
  const sky = {
    sunDir,
    sunColor,
    topColor,
    horizonColor,
    fogColor,
    fogDensity: 0.008,
    night: 0,
    rays: 0.5,
    sunIntensity: 3,
    exposure: 1,
    sunElevation: 10,
    cloudDrift: 0,
    time: 0,
  };

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTop: { value: topColor },
      uHorizon: { value: horizonColor },
      uSunColor: { value: sunColor },
      uSunDir: { value: sunDir },
      uNight: { value: 0 },
      uTime: { value: 0 },
      uCloud: { value: 1 },
      uCover: { value: 0.4 },
    },
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });

  const dome = new THREE.Mesh(new THREE.SphereGeometry(SKY_RADIUS, 40, 20), material);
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
    opacity: 0.85,
  });
  const sunSprite = new THREE.Sprite(spriteMat);
  sunSprite.scale.setScalar(170);
  sunSprite.renderOrder = 5;
  scene.add(sunSprite);

  // Lighting rig.
  const SHADOW_RADIUS = 78;
  const sunLight = new THREE.DirectionalLight(0xffffff, 3);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024);
  const sc = sunLight.shadow.camera;
  sc.left = -SHADOW_RADIUS;
  sc.right = SHADOW_RADIUS;
  sc.top = SHADOW_RADIUS;
  sc.bottom = -SHADOW_RADIUS;
  sc.near = 10;
  sc.far = 300;
  sc.updateProjectionMatrix();
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 0.06;
  sunLight.shadow.intensity = 0.82;
  sunLight.target.position.set(0, 2, -10);
  scene.add(sunLight);
  scene.add(sunLight.target);

  const hemiLight = new THREE.HemisphereLight(0xbcd8f5, 0x666a60, 0.95);
  scene.add(hemiLight);

  scene.fog = new THREE.FogExp2(0xa9c8d8, 0.005);
  scene.background = new THREE.Color(0xa9c8d8);

  const moonDir = new THREE.Vector3(
    Math.sin(THREE.MathUtils.degToRad(MOON_AZ)) * Math.cos(THREE.MathUtils.degToRad(MOON_EL)),
    Math.sin(THREE.MathUtils.degToRad(MOON_EL)),
    -Math.cos(THREE.MathUtils.degToRad(MOON_AZ)) * Math.cos(THREE.MathUtils.degToRad(MOON_EL)),
  ).normalize();

  let currentT = 0.4;

  function applyTime(t, time = sky.time) {
    t = clamp(t, 0, 1);
    currentT = t;
    sky.time = time;
    const elDeg = sampleStops(STOPS, t, 'el');
    const azDeg = sampleStops(STOPS, t, 'az');
    const az = THREE.MathUtils.degToRad(azDeg);
    const el = THREE.MathUtils.degToRad(elDeg);
    sky.night = sampleStops(STOPS, t, 'night');
    sky.sunElevation = elDeg;

    // Night → the key light and sky disc switch to the moon.
    const useMoon = elDeg < -1.0;
    if (useMoon) sunDir.copy(moonDir);
    else sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();

    sampleColorStops(STOPS, t, 'top', topColor);
    sampleColorStops(STOPS, t, 'horizon', horizonColor);
    sampleColorStops(STOPS, t, 'sun', sunColor);
    sky.rays = sampleStops(STOPS, t, 'rays');
    sky.sunIntensity = sampleStops(STOPS, t, 'sunI');
    sky.exposure = sampleStops(STOPS, t, 'exposure');
    sky.fogDensity = sampleStops(STOPS, t, 'fogD');
    material.uniforms.uNight.value = sky.night;
    material.uniforms.uTime.value = time;
    material.uniforms.uCover.value = sampleStops(STOPS, t, 'cloud');

    sunLight.color.copy(sunColor);
    sunLight.intensity = sky.sunIntensity;
    sunLight.position.copy(sunDir).multiplyScalar(130).add(sunLight.target.position);
    sunLight.target.updateMatrixWorld();

    sampleColorStops(STOPS, t, 'hemiSky', hemiLight.color);
    sampleColorStops(STOPS, t, 'hemiGround', hemiLight.groundColor);
    hemiLight.intensity = sampleStops(STOPS, t, 'hemiI');

    sampleColorStops(STOPS, t, 'fog', fogColor);
    scene.fog.color.copy(fogColor);
    scene.fog.density = sky.fogDensity;
    scene.background.copy(fogColor);
    renderer.toneMappingExposure = sky.exposure;

    // Sun sprite: the disc is hidden once the sun drops behind the horizon
    // (the moon takes over the same sprite).
    sunSprite.visible = useMoon || elDeg > -3;
    spriteMat.color.copy(sunColor);
    spriteMat.opacity = clamp(0.9 * (1 - Math.max(0, sky.night - 0.55) * 1.2), 0, 1);
    sunSprite.scale.setScalar(useMoon ? 95 : 170);
  }

  function follow(cam, dt = 0) {
    dome.position.copy(cam.position);
    dome.updateMatrix();
    sky.cloudDrift += dt;
    sunSprite.position.copy(cam.position).addScaledVector(sunDir, 560);
  }

  /** Shadow resolution per quality preset. */
  function setQuality(level) {
    const size = level === 'high' ? 2048 : level === 'medium' ? 1536 : 1024;
    if (sunLight.shadow.mapSize.x === size) return;
    sunLight.shadow.mapSize.set(size, size);
    if (sunLight.shadow.map) {
      sunLight.shadow.map.dispose();
      sunLight.shadow.map = null;
    }
  }

  return { applyTime, follow, setQuality, sky, sunLight, hemiLight, material, sunSprite, get t() { return currentT; } };
}
