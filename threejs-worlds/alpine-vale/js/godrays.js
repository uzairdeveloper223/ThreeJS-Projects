// Procedural god rays (screen-space, multi-pass).
//
//   1. SCENE  - the world is rendered into an HDR target (with a depth texture).
//   2. RAYS   - a half-resolution pass marches from every pixel toward the sun's
//               screen position through the actual scene colours. Only bright sky
//               pixels (sun-lit haze / sun disc) emit light, so trunks, crowns and
//               branches between camera and sun carve the shafts in real time.
//               Samples are jittered per pixel and per frame, and a drifting dust
//               noise (advected by the real wind direction) modulates the beams.
//   3. BLUR   - separable Gaussian blur across two small targets removes the
//               sample noise and gives each shaft a soft feathered edge.
//   4. COMPOSITE - adds the rays, attenuated by scene depth so they never paint
//               over close foreground objects, then tone-maps and outputs sRGB.
import * as THREE from 'three';

const PASS_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4( position.xy, 0.0, 1.0 );
  }
`;

const RAYS_FRAG = /* glsl */ `
  uniform sampler2D tScene;
  uniform vec2 uSun;
  uniform float uDensity;
  uniform float uDecay;
  uniform float uThreshold;
  uniform float uKnee;
  uniform float uTime;
  uniform float uStrength;
  uniform vec2 uWindDir;
  uniform float uWindAmount;
  varying vec2 vUv;

  float hash12( vec2 p ) {
    vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
    p3 += dot( p3, p3.yzx + 33.33 );
    return fract( ( p3.x + p3.y ) * p3.z );
  }

  float vnoise( vec2 p ) {
    vec2 i = floor( p );
    vec2 f = fract( p );
    f = f * f * ( 3.0 - 2.0 * f );
    float a = hash12( i );
    float b = hash12( i + vec2( 1.0, 0.0 ) );
    float c = hash12( i + vec2( 0.0, 1.0 ) );
    float d = hash12( i + vec2( 1.0, 1.0 ) );
    return mix( mix( a, b, f.x ), mix( c, d, f.x ), f.y );
  }

  #define SAMPLES 44

  void main() {
    // Per-pixel / per-frame jitter: rotating the offset pattern turns banding
    // into fine grain, which the blur pass averages away while the beams drift.
    float frame = floor( uTime * 24.0 );
    float ang = hash12( gl_FragCoord.xy + frame * 1.37 ) * 6.2831853;
    vec2 jitter = vec2( cos( ang ), sin( ang ) ) * 0.85;

    vec2 delta = ( vUv - uSun ) * uDensity / float( SAMPLES );
    vec2 uv = vUv + delta * jitter;
    vec3 acc = vec3( 0.0 );
    float weight = 1.0;
    float total = 0.0;

    // Wind-advected dust field: the beams brighten and dim as motes drift through.
    float wind = 0.35 + uWindAmount;
    vec2 flow = uWindDir * uTime * 0.55;

    for ( int i = 0; i < SAMPLES; i++ ) {
      uv -= delta;
      vec2 suv = clamp( uv, vec2( 0.002 ), vec2( 0.998 ) );
      vec3 c = texture2D( tScene, suv ).rgb;
      float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
      // Sun-lit sky / haze / sun disc emit; foliage, trunks and ground do not.
      float mask = smoothstep( uThreshold, uThreshold + uKnee, l );
      // Moving dust streaks: stretched along the wind axis so they read as drifting shafts.
      vec2 q = suv * vec2( 7.0, 5.0 ) + flow * ( 0.5 + 0.12 * float( i ) );
      float dust = vnoise( q ) * 0.65 + vnoise( q * 2.3 + vec2( 4.1, 1.7 ) ) * 0.35;
      float beam = 0.62 + 0.55 * dust * wind;
      // Subtle shimmer traveling outward from the sun.
      beam *= 0.9 + 0.1 * sin( uTime * 1.6 + float( i ) * 0.5 + dust * 6.0 );
      acc += c * mask * beam * weight;
      total += weight;
      weight *= uDecay;
    }

    acc /= max( total, 0.0001 );
    gl_FragColor = vec4( acc * uStrength, 1.0 );
  }
`;

const BLUR_FRAG = /* glsl */ `
  uniform sampler2D tInput;
  uniform vec2 uStep; // one texel along the blur axis, scaled by the pass radius
  varying vec2 vUv;

  void main() {
    vec3 c = texture2D( tInput, vUv ).rgb * 0.227027;
    c += texture2D( tInput, vUv + uStep * 1.384615 ).rgb * 0.316216;
    c += texture2D( tInput, vUv - uStep * 1.384615 ).rgb * 0.316216;
    c += texture2D( tInput, vUv + uStep * 3.230769 ).rgb * 0.070270;
    c += texture2D( tInput, vUv - uStep * 3.230769 ).rgb * 0.070270;
    gl_FragColor = vec4( c, 1.0 );
  }
`;

const COMPOSITE_FRAG = /* glsl */ `
  #include <packing>
  uniform sampler2D tScene;
  uniform sampler2D tRays;
  uniform sampler2D tDepth;
  uniform vec2 uRayTexel;
  uniform vec3 uTint;
  uniform vec3 uSunColor;
  uniform vec2 uSun;
  uniform float uSunVis;
  uniform float uRayIntensity;
  uniform float uVignette;
  uniform float uNear;
  uniform float uFar;
  uniform float uHasDepth;
  uniform vec2 uResolution;
  varying vec2 vUv;

  float hash12( vec2 p ) {
    vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
    p3 += dot( p3, p3.yzx + 33.33 );
    return fract( ( p3.x + p3.y ) * p3.z );
  }

  void main() {
    vec3 scene = texture2D( tScene, vUv ).rgb;

    // Feather the low-res rays a little more while upsampling.
    vec3 rays = texture2D( tRays, vUv ).rgb * 0.36;
    rays += texture2D( tRays, vUv + uRayTexel * vec2( 1.6, 0.0 ) ).rgb * 0.16;
    rays += texture2D( tRays, vUv + uRayTexel * vec2( -1.6, 0.0 ) ).rgb * 0.16;
    rays += texture2D( tRays, vUv + uRayTexel * vec2( 0.0, 1.6 ) ).rgb * 0.16;
    rays += texture2D( tRays, vUv + uRayTexel * vec2( 0.0, -1.6 ) ).rgb * 0.16;

    // Depth-aware occlusion: foreground trees / grass receive almost no light
    // from the beam overlay, distant haze and sky receive all of it.
    float occl = 1.0;
    if ( uHasDepth > 0.5 ) {
      float depth = texture2D( tDepth, vUv ).x;
      float viewZ = -perspectiveDepthToViewZ( depth, uNear, uFar );
      occl = smoothstep( 4.0, 30.0, viewZ );
      occl *= occl;
    }

    vec3 col = scene;
    // Additive shafts coloured by the sun, shifted toward white near the core.
    col += rays * mix( uTint, vec3( 1.0 ), 0.25 ) * uRayIntensity * occl;

    // Wide atmospheric bloom around the sun's screen position.
    vec2 sd = ( vUv - uSun ) * vec2( uResolution.x / uResolution.y, 1.0 );
    float dist = length( sd );
    float halo = exp( -dist * 3.4 ) * 0.55 + exp( -dist * 1.25 ) * 0.16;
    col += uSunColor * halo * uSunVis * 0.55 * occl;

    // Corner falloff keeps the eye in the middle of the frame.
    vec2 q = vUv - 0.5;
    float vig = 1.0 - uVignette * dot( q, q ) * 2.2;
    col *= clamp( vig, 0.0, 1.0 );

    // Film grain (tiny) breaks up gradient banding in the sky.
    float grain = ( hash12( gl_FragCoord.xy + fract( uNear ) ) - 0.5 ) * 0.012;
    col += grain * ( 0.25 + dot( col, vec3( 0.333 ) ) );

    gl_FragColor = vec4( max( col, 0.0 ), 1.0 );
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const RAY_SCALE = { low: 0.38, medium: 0.5, high: 0.62 };
const MSAA = { low: 0, medium: 2, high: 4 };
const BLUR_RADIUS = { low: 1.1, medium: 1.5, high: 1.9 };

export function createGodRays(renderer) {
  const halfFloat =
    renderer.extensions.has('EXT_color_buffer_half_float') || renderer.extensions.has('EXT_color_buffer_float');
  const rtType = halfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;

  let width = 1;
  let height = 1;
  let rayScale = RAY_SCALE.medium;
  let msaa = MSAA.medium;
  let blurRadius = BLUR_RADIUS.medium;
  let depthOk = true;

  let rtScene = null;
  let rtRaysA = null;
  let rtRaysB = null;

  const passScene = new THREE.Scene();
  const passCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), null);
  quad.frustumCulled = false;
  passScene.add(quad);

  // 1x1 placeholder so the depth sampler is always valid even without depth textures.
  const dummyDepth = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  dummyDepth.needsUpdate = true;

  const uniforms = {
    tScene: { value: null },
    tRaysA: { value: null },
    tRaysB: { value: null },
    tDepth: { value: dummyDepth },
    uRayTexel: { value: new THREE.Vector2(1 / 512, 1 / 512) },
  };

  const raysMat = new THREE.ShaderMaterial({
    uniforms: {
      tScene: uniforms.tScene,
      uSun: { value: new THREE.Vector2(0.5, 0.8) },
      uDensity: { value: 0.92 },
      uDecay: { value: 0.968 },
      uThreshold: { value: 0.82 },
      uKnee: { value: 1.15 },
      uTime: { value: 0 },
      uStrength: { value: 1 },
      uWindDir: { value: new THREE.Vector2(1, 0) },
      uWindAmount: { value: 0.35 },
    },
    vertexShader: PASS_VERT,
    fragmentShader: RAYS_FRAG,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });

  const blurMat = new THREE.ShaderMaterial({
    uniforms: {
      tInput: { value: null },
      uStep: { value: new THREE.Vector2() },
    },
    vertexShader: PASS_VERT,
    fragmentShader: BLUR_FRAG,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });

  const compositeMat = new THREE.ShaderMaterial({
    uniforms: {
      tScene: uniforms.tScene,
      tRays: uniforms.tRaysA,
      tDepth: uniforms.tDepth,
      uRayTexel: uniforms.uRayTexel,
      uTint: { value: new THREE.Color(1, 1, 1) },
      uSunColor: { value: new THREE.Color(1, 1, 1) },
      uSun: { value: new THREE.Vector2(0.5, 0.8) },
      uSunVis: { value: 0 },
      uRayIntensity: { value: 0 },
      uVignette: { value: 0.24 },
      uNear: { value: 0.08 },
      uFar: { value: 900 },
      uHasDepth: { value: 0 },
      uResolution: { value: new THREE.Vector2(1280, 800) },
    },
    vertexShader: PASS_VERT,
    fragmentShader: COMPOSITE_FRAG,
    depthTest: false,
    depthWrite: false,
    toneMapped: true,
  });

  const stats = { calls: 0, triangles: 0 };

  function disposeTargets() {
    for (const rt of [rtScene, rtRaysA, rtRaysB]) if (rt) rt.dispose();
    rtScene = rtRaysA = rtRaysB = null;
  }

  function buildTargets() {
    disposeTargets();
    const rw = Math.max(2, Math.ceil(width * rayScale));
    const rh = Math.max(2, Math.ceil(height * rayScale));

    rtScene = new THREE.WebGLRenderTarget(width, height, {
      type: rtType,
      depthBuffer: true,
      stencilBuffer: false,
      samples: msaa,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
    });
    rtScene.texture.name = 'elderwood.scene';
    rtScene.texture.colorSpace = THREE.NoColorSpace;

    if (depthOk) {
      try {
        const depthTex = new THREE.DepthTexture(width, height);
        depthTex.type = THREE.UnsignedIntType;
        depthTex.format = THREE.DepthFormat;
        depthTex.minFilter = THREE.NearestFilter;
        depthTex.magFilter = THREE.NearestFilter;
        rtScene.depthTexture = depthTex;
      } catch (err) {
        depthOk = false;
      }
    }

    const rayOpts = {
      type: rtType,
      depthBuffer: false,
      stencilBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
    };
    rtRaysA = new THREE.WebGLRenderTarget(rw, rh, rayOpts);
    rtRaysA.texture.colorSpace = THREE.NoColorSpace;
    rtRaysB = new THREE.WebGLRenderTarget(rw, rh, rayOpts);
    rtRaysB.texture.colorSpace = THREE.NoColorSpace;

    uniforms.tScene.value = rtScene.texture;
    uniforms.tRaysA.value = rtRaysA.texture;
    uniforms.tRaysB.value = rtRaysB.texture;
    if (rtScene.depthTexture) {
      uniforms.tDepth.value = rtScene.depthTexture;
      compositeMat.uniforms.uHasDepth.value = 1;
    } else {
      compositeMat.uniforms.uHasDepth.value = 0;
    }
    uniforms.uRayTexel.value.set(1 / rw, 1 / rh);
    compositeMat.uniforms.uResolution.value.set(width, height);
    // The depth texture is opaque to the shader when unavailable; the occl term
    // then simply evaluates to full visibility.
    compositeMat.uniforms.uRayIntensity.value = 0;
  }

  /** Drawing-buffer size in real pixels (already includes pixel ratio). */
  function setSize(pxWidth, pxHeight) {
    const w = Math.max(2, Math.floor(pxWidth));
    const h = Math.max(2, Math.floor(pxHeight));
    if (w === width && h === height && rtScene && rtRaysA && rtRaysB) return;
    width = w;
    height = h;
    buildTargets();
  }

  function setQuality(level) {
    const scale = RAY_SCALE[level] || RAY_SCALE.medium;
    const samples = MSAA[level] ?? MSAA.medium;
    blurRadius = BLUR_RADIUS[level] || BLUR_RADIUS.medium;
    if (scale === rayScale && samples === msaa) return;
    rayScale = scale;
    msaa = samples;
    buildTargets();
  }

  const sunWorld = new THREE.Vector3();
  const ndc = new THREE.Vector3();
  const toSun = new THREE.Vector3();
  const WHITE = new THREE.Color(1, 1, 1);

  function runPass(material, target) {
    quad.material = material;
    renderer.setRenderTarget(target);
    renderer.render(passScene, passCamera);
  }

  /**
   * Render the full frame. Returns the scene-pass render info via `stats`.
   * `windState` is the live wind state ({ dirX, dirZ, wind }) so the dust
   * inside the beams drifts with the same wind that sways the trees.
   */
  function render(scene, camera, time, rays, sunDir, sunColor, isNight, windState) {
    // --- 1. scene into the HDR buffer (no tone mapping when rendering to a target) ---
    renderer.setRenderTarget(rtScene);
    renderer.render(scene, camera);
    stats.calls = renderer.info.render.calls;
    stats.triangles = renderer.info.render.triangles;

    // --- 2. where is the sun on screen, and how strongly does it shine? ---
    camera.getWorldDirection(toSun);
    const facing = toSun.dot(sunDir);
    sunWorld.copy(camera.position).addScaledVector(sunDir, 430);
    ndc.copy(sunWorld).project(camera);
    const off = Math.max(Math.abs(ndc.x), Math.abs(ndc.y));
    const vis = THREE.MathUtils.smoothstep(facing, -0.05, 0.22) * (1 - THREE.MathUtils.smoothstep(off, 1.05, 2.0));
    const rayAmt = rays * vis * (1 - isNight * 0.9);
    const sunU = ndc.x * 0.5 + 0.5;
    const sunV = ndc.y * 0.5 + 0.5;

    compositeMat.uniforms.uSun.value.set(sunU, sunV);
    compositeMat.uniforms.uTint.value.copy(sunColor).lerp(WHITE, 0.3);
    compositeMat.uniforms.uSunColor.value.copy(sunColor);
    compositeMat.uniforms.uNear.value = camera.near;
    compositeMat.uniforms.uFar.value = camera.far;
    compositeMat.uniforms.uSunVis.value = vis * (1 - isNight * 0.85) * (0.35 + rays * 0.65);

    let rayIntensity = 0;
    if (rayAmt > 0.015) {
      const rw = rtRaysA.width;
      const rh = rtRaysA.height;
      raysMat.uniforms.uSun.value.set(sunU, sunV);
      raysMat.uniforms.uTime.value = time;
      raysMat.uniforms.uStrength.value = rayAmt;
      if (windState) {
        raysMat.uniforms.uWindDir.value.set(windState.dirX, windState.dirZ);
        raysMat.uniforms.uWindAmount.value = windState.wind;
      }

      // 2a. radial march (bright pixels -> sun) into rtRaysA
      runPass(raysMat, rtRaysA);

      // 2b. separable Gaussian blur: A -> B horizontal, B -> A vertical
      blurMat.uniforms.tInput.value = rtRaysA.texture;
      blurMat.uniforms.uStep.value.set(blurRadius / rw, 0);
      runPass(blurMat, rtRaysB);
      blurMat.uniforms.tInput.value = rtRaysB.texture;
      blurMat.uniforms.uStep.value.set(0, blurRadius / rh);
      runPass(blurMat, rtRaysA);

      rayIntensity = 1.55;
    }

    // --- 3. composite to the canvas ---
    compositeMat.uniforms.uRayIntensity.value = rayIntensity;
    runPass(compositeMat, null);
  }

  return { render, setSize, setQuality, stats, isHDR: halfFloat };
}
