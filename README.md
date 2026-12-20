# ThreeJS-Projects

Hand-built experiments with [Three.js](https://threejs.org/) and the Web Audio API. Everything runs straight in the browser — no build step, no bundler, no downloaded assets.

## Live

- **Project hub:** https://uzairdeveloper223.github.io/ThreeJS-Projects/
- **Three.js Worlds gallery:** https://uzairdeveloper223.github.io/ThreeJS-Projects/threejs-worlds/
- **Elderwood (live):** https://uzairdeveloper223.github.io/ThreeJS-Projects/threejs-worlds/elderwood/
- **Alpine Vale (live):** https://uzairdeveloper223.github.io/ThreeJS-Projects/threejs-worlds/alpine-vale/

## Worlds

| World | Status | What it is |
| --- | --- | --- |
| [Elderwood](threejs-worlds/elderwood/) | Live | A breathing forest glade you can explore in orbit view or walk through in first person: procedural volumetric sun shafts, varied hand-built tree models, traveling wind gusts that shed leaves, foliage that parts around your legs, fireflies at dusk, a synthesised forest soundscape and saplings you can plant. |
| [Alpine Vale](threejs-worlds/alpine-vale/) | Live | Snow-lit peaks over an emerald tarn with a live water simulation: a GPU shallow-water solver drives waves, a plunging waterfall, streams, buoyant driftwood and ice floes. Drop stones, crack ice, send gusts, and watch dawn turn to a starry mountain night with a synthesised alpine soundscape. |
| Crystal Hollow | In the workshop | A cavern of glowing crystal spires and drifting spores. |
| Sakura Drift | In the workshop | Cherry-blossom hillside with petals riding the wind. |
| Borealis | In the workshop | Arctic lake under a shifting aurora. |
| Dune Requiem | In the workshop | Wind-sculpted dunes and half-buried ruins at last light. |

## Elderwood controls

| Input | Action |
| --- | --- |
| **Orbit view / Walk in first person** buttons, or `V` / `C` | Switch camera mode |
| Drag | Orbit the camera (orbit view) or look around (walk mode) |
| Scroll / pinch | Zoom in and out (orbit view) |
| Click the view, then move the mouse | Mouse-look in walk mode (`Esc` releases the pointer) |
| `W` `A` `S` `D` or arrows / `Shift` | Walk and run in first person; trees block your path and grass, ferns and flowers bend aside |
| Click / tap the ground, or `E` / `Space` in walk mode | Plant a sapling at the ring (green = valid spot) |
| `G` or **Send a gust** | Send a gust front through the canopy — pines whip, leaves lift and swirl, the sound sweeps across |
| `P` or `B`, or **Sapling** buttons | Switch between pine and broadleaf saplings |
| `M` or **Sound** button | Toggle the procedural soundscape (starts on first click/tap/key) |
| `1` `2` `3` `0` or **Quality** buttons | Low / Medium / High / Auto |
| **Time of day** slider | Dawn → midday → golden hour → dusk → starry night |
| Touch in walk mode | Left joystick to walk, drag to look, **Plant** button |

Auto quality watches the frame rate and steps between low, medium and high to stay smooth on integrated GPUs.

## Alpine Vale controls

| Input | Action |
| --- | --- |
| Drag | Orbit the camera around the tarn |
| Scroll / pinch | Zoom in and out |
| Click the lake, or `D` / **Drop a stone** | Drop a stone into deeper water — it plunges in, kicks the shallow-water sim, shoves floe and log, throws droplets and plays a synthesised splash |
| `C` / **Crack the ice** | Snap a crack across the ice sheet — impulse rings through the sim, the floes lurch, a sharp crack and resonant ping ring out |
| `G` or **Send a gust** | Send a gust front across the valley — trees and grass bend, snow and mist lean with it, ripples race across the tarn, whoosh sweeps the stereo field |
| `M` or **Sound** button | Toggle the procedural soundscape (starts on first click/tap/key) |
| `1` `2` `3` `0` or **Quality** buttons | Low / Medium / High / Auto |
| **Time of day** slider | Dawn → morning → midday → afternoon → golden hour → dusk → starry night (the key light becomes the moon) |

Auto quality watches the frame rate and steps between low, medium and high to stay smooth on integrated GPUs. It also scales the water simulation grid (112², 160², 224²), scenery counts, shadow resolution and render scale.

## How Alpine Vale is built

- **Real-time shallow-water simulation (`watersim.js`):** a ping-pong half-float render target stores height, previous height and foam. Every fixed 1/60 s substep (up to three per frame) integrates the 2D wave equation on a 9-point Laplacian with depth-dependent wave speed (c = √(g·depth)), a wet/dry mask sampled from a 256² bed heightfield, shoreline damping and an outer sponge. Forcing terms add travelling wind pressure, a churning plunge pool under the falls and decaying splash impulses. A tiny RGBA8 probe pass reads surface heights back to the CPU for the floating bodies.
- **Lake surface (`water.js`):** a 128×124 plane displaced by the simulated height and normals, plus analytic wind ripples. Shading combines Fresnel sky reflection, sun/moon glint, an emerald → deep absorption gradient, back-lit subsurface glow, sim foam memory and lacy shoreline foam. Discards against the bed heightfield give a soft wet shoreline and a naturally drying river mouth.
- **Buoyant floaters:** a weathered log and two ice floes sample the simulated surface at three points (centre and two offsets) and run damped-spring buoyancy with slope-driven tilt, wind drift, shore/outflow collision, and wakes that feed splashes back into the sim. Dropped stones and ice cracks apply radial impulses to them.
- **Waterfall and streams (`waterfall.js`):** the main fall is a projectile-parabolic ribbon launched from the lip with physically derived flight time T = √(2h/g), backed by a darker sheet; a plateau stream feeds the lip and an outflow river leaves the tarn to the south. All three share an advected-noise flow shader with ragged edges, foam gaps, sparkles and sky-lit body colour.
- **Terrain (`terrain.js`):** lake basin, north cliff plateau, carved stream flumes, outflow valley and a ridged-noise mountain ring with a gap for the outflow. The 220² mesh is warped so cells are ~3× finer around the tarn and cliff face. Vertex colours layer meadow, heather, forest floor, bedded rock strata and altitude snow over a neutral mottled detail texture.
- **Sky, light and weather (`sky.js`, `particles.js`, `scenery.js`):** a single time-of-day slider drives sun/moon direction, sky gradient, fbm clouds, stars and Milky Way, fog, exposure and colours. GPU snow always surrounds the camera, waterfall mist puffs rise from the plunge pool, falling stones and splash droplets follow gravity and drag on the CPU. Hundreds of instanced snow-dusted firs, glacier-worn boulders and grass tufts sway in the same wind simulation.
- **Post-processing (`godrays.js`, shared with Elderwood):** HDR scene render with depth, jittered radial light march from bright sky pixels toward the sun, wind-advected dust, separable blur, depth-aware composite with sun halo and film grain.
- **Web Audio (`audio.js`):** synthesised waterfall roar (low, mid and hiss voices), stream babble with scheduled bubbles, stereo wind beds, gust whooshes, four alpine bird species, a night owl, stone splashes, ice cracks and a convolution reverb built from a synthesised valley impulse — nothing is downloaded.

## How it is built

- **Three.js r187**, vendored locally under `threejs-worlds/vendor/three/` and loaded with a native import map, so the site works offline and on GitHub Pages with no bundler.
- **WebGLRenderer** with ACES tone mapping, PCF shadow maps and an orbit camera.
- **Procedural everything:** terrain heights from value noise, canvas-painted ground texture, shader-based sky/stars/moon and GPU-animated pollen, fireflies and leaves. No textures, models or audio files are downloaded.
- **Varied tree models:** 6 pine and 6 broadleaf variants (plus 4 variants each of ferns, grass, flowers, rocks and mushrooms), built in code. Pines have bent trunks, root flare, 6–8 ragged drooping bough tiers with stray boughs; broadleaf trees have lumpy multi-blob crowns feathered with leaf tufts and real branches. One `InstancedMesh` per variant keeps draw calls low while every tree differs.
- **Procedural god rays:** a multi-pass post pipeline — HDR scene render with depth, a jittered radial light march from bright sky pixels toward the sun, wind-advected dust noise, separable blur, then a composite that adds the shafts with depth-aware occlusion, sun halo and film grain. Shafts are carved by whatever actually stands in the beam and update every frame as camera, sun, trees and wind move.
- **Procedural wind:** a small simulation (`wind.js`) with a wandering wind direction, layered turbulence and up to four traveling gust fronts. The same uniforms and GLSL feed the tree shaders, particle shaders and the audio mix, so what you see and hear is one wind.
- **First-person walk mode:** pointer-lock mouse-look (drag fallback, touch joystick), head bob, tree collision, footsteps that change with the ground, foliage that parts around the player (vertex shader trample), and crosshair planting.
- **Web Audio:** stereo multi-band wind bed, leaf hiss, convolution reverb built from a synthesised forest impulse, six songbird/woodpecker/cuckoo species, night crickets and owl, stereo gust whooshes, and surface-aware footsteps and rustles — all synthesised.
- **Interaction:** analytic ray-march against the terrain height function for picking and planting, click-vs-drag detection, and a growth animation for planted saplings.

## Run locally

Serve the repository root with any static server:

```bash
python3 -m http.server 8080
# then open http://localhost:8080/threejs-worlds/elderwood/
# or http://localhost:8080/threejs-worlds/alpine-vale/
```

## Layout

```
index.html                     project hub
threejs-worlds/
  index.html                   worlds gallery
  vendor/three/                vendored three.js r187 + OrbitControls + BufferGeometryUtils
  elderwood/
    index.html
    css/style.css
    js/
      main.js                  renderer, terrain mesh, orbit + walk mode, planting, UI, frame loop
      terrain.js               height function + world constants
      sky.js                   sky dome shader, sun sprite, time-of-day palette, lights
      wind.js                  procedural wind simulation, shared uniforms + GLSL
      forest.js                variant tree/understory models, wind + trample shader, planting, collision
      godrays.js               multi-pass procedural god-ray pipeline
      particles.js             wind-driven pollen, fireflies, drifting leaves
      textures.js              canvas-painted textures
      audio.js                 procedural soundscape with convolution reverb
      util.js                  noise + math helpers
  alpine-vale/
    index.html
    css/style.css
    js/
      main.js                  renderer, warped terrain mesh, wind sim, stones, ice cracks, UI, frame loop
      terrain.js               tarn basin, cliff plateau, flumes, mountain ring + world constants
      watersim.js              GPU shallow-water simulation, bed heightfield, splash + falls forcing, height probes
      water.js                 lake surface shader, buoyant log and ice floes
      waterfall.js             waterfall, plateau stream and outflow river ribbons
      sky.js                   sky dome, clouds, stars, sun/moon sprite, time-of-day palette, lights
      scenery.js               instanced snow-dusted firs, boulders, grass with wind sway
      particles.js             camera-following snow, falls mist puffs, CPU splash droplets
      textures.js              canvas-painted detail, glow and puff textures
      godrays.js               procedural god-ray pipeline (shared design)
      audio.js                 synthesised alpine soundscape (falls, stream, wind, birds, splashes)
      util.js                  noise + math helpers
```

## Credits

- [three.js](https://threejs.org/) © three.js authors, MIT License (vendored, unmodified).
