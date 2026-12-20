// Procedural canvas textures. No image files to download, everything is painted
// at boot so the repo stays small and the colours stay consistent.
import * as THREE from 'three';
import { mulberry32 } from './util.js';

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Mottled grass floor. Tiles seamlessly because every blob is wrapped. */
export function makeGroundTexture(renderer) {
  const S = 256;
  const canvas = makeCanvas(S, S);
  const ctx = canvas.getContext('2d');
  const rnd = mulberry32(1337);

  ctx.fillStyle = '#5d7a3a';
  ctx.fillRect(0, 0, S, S);

  const palette = ['#4c6a2d', '#6f8c44', '#7f9a4c', '#3f5a27', '#8a8f4a', '#5a6d33', '#6b7c3c', '#93884f'];
  const blob = (x, y, r, color, alpha) => {
    for (let ox = -S; ox <= S; ox += S) {
      for (let oy = -S; oy <= S; oy += S) {
        const g = ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        g.addColorStop(0, color);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.globalAlpha = alpha;
        ctx.fillStyle = g;
        ctx.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
      }
    }
  };

  for (let i = 0; i < 260; i++) {
    blob(rnd() * S, rnd() * S, 8 + rnd() * 26, palette[Math.floor(rnd() * palette.length)], 0.22 + rnd() * 0.3);
  }
  for (let i = 0; i < 500; i++) {
    blob(rnd() * S, rnd() * S, 1 + rnd() * 3, rnd() > 0.5 ? '#a9b56a' : '#2f4520', 0.35 + rnd() * 0.35);
  }
  // A few leaf-litter browns.
  for (let i = 0; i < 60; i++) {
    blob(rnd() * S, rnd() * S, 3 + rnd() * 9, '#6a5634', 0.18);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  return tex;
}

/** Vertical light streaks used by the god-ray cards. Alpha carries the shape. */
export function makeShaftTexture() {
  const W = 64;
  const H = 256;
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(W, H);
  const rnd = mulberry32(77);
  // Column intensity: seams are avoided by using whole-period sines.
  const cols = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    const a = (x / W) * Math.PI * 2;
    cols[x] =
      0.62 +
      0.2 * Math.sin(a * 3 + 0.4) +
      0.14 * Math.sin(a * 7 + 1.7) +
      0.1 * Math.sin(a * 13 + 2.6) +
      0.06 * Math.sin(a * 23 + 0.8);
  }
  for (let y = 0; y < H; y++) {
    const v = y / (H - 1);
    for (let x = 0; x < W; x++) {
      const a = (x / W) * Math.PI * 2;
      const wob = 0.78 + 0.22 * Math.sin(v * 9 + a * 2 + 0.7) + 0.1 * Math.sin(v * 21 - a * 5);
      const edge = Math.min(1, x / 9, (W - 1 - x) / 9);
      let alpha = Math.max(0, cols[x] * wob) * (0.35 + 0.65 * Math.min(1, edge));
      alpha = Math.min(1, alpha);
      const i = (y * W + x) * 4;
      img.data[i] = 255;
      img.data[i + 1] = 255;
      img.data[i + 2] = 255;
      img.data[i + 3] = Math.round(alpha * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/** Soft radial glow for the sun sprite. */
export function makeGlowTexture() {
  const S = 128;
  const canvas = makeCanvas(S, S);
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0.0, 'rgba(255,255,255,1)');
  g.addColorStop(0.12, 'rgba(255,244,214,0.95)');
  g.addColorStop(0.32, 'rgba(255,214,150,0.42)');
  g.addColorStop(0.62, 'rgba(255,180,110,0.12)');
  g.addColorStop(1.0, 'rgba(255,160,90,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
