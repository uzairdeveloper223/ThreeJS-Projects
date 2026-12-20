# ThreeJS-Projects

Hand-built experiments with [Three.js](https://threejs.org/) and the Web Audio API. Everything runs straight in the browser — no build step, no bundler, no downloaded assets.

## Live

- **Project hub:** https://uzairdeveloper223.github.io/ThreeJS-Projects/
- **Three.js Worlds gallery:** https://uzairdeveloper223.github.io/ThreeJS-Projects/threejs-worlds/
- **Elderwood (live):** https://uzairdeveloper223.github.io/ThreeJS-Projects/threejs-worlds/elderwood/

## Worlds

| World | Status | What it is |
| --- | --- | --- |
| [Elderwood](threejs-worlds/elderwood/) | Live | A breathing forest glade you can explore in orbit view or walk through in first person: procedural volumetric sun shafts, varied hand-built tree models, traveling wind gusts that shed leaves, foliage that parts around your legs, fireflies at dusk, a synthesised forest soundscape and saplings you can plant. |
| Alpine Vale | In the workshop | Snow-lit peaks over an emerald lake, fed by a river and waterfall. |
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
```

## Credits

- [three.js](https://threejs.org/) © three.js authors, MIT License (vendored, unmodified).
