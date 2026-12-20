// Procedural canvas textures for Alpine Vale. Nothing is downloaded; every
// texture is painted at boot so the palette stays consistent.
import * as THREE from 'three';
import { mulberry32 } from './util.js';

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/**
 * Neutral luminance detail map for the terrain. The real colours come from
 * per-vertex shading (meadow, rock, snow) multiplied by this map, so it is
 * kept near neutral grey with mottled patches, scree flecks, lichen and fine
 * grass strokes. Tiles seamlessly because every blob is drawn wrapped.
 */
export function makeGroundTexture(renderer) {
  const S = 256;
  const canvas = makeCanvas(S, S);
  const ctx = canvas.getContext('2d');
  const rnd = mulberry32(9042);

  ctx.fillStyle = '#b6b4a8';
  ctx.fillRect(0, 0, S, S);

  const palette = ['#a3a394', '#c8c6b8', '#9b9c8e', '#d0cdbd', '#8f9288', '#bfbcae', '#b0b2a0'];
  const blob = (x, y, r, color, alpha, yScale = 1) => {
    for (let ox = -S; ox <= S; ox += S) {
      for (let oy = -S; oy <= S; oy += S) {
        ctx.save();
        ctx.translate(x + ox, y + oy);
        ctx.scale(1, yScale);
        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
        g.addColorStop(0, color);
        g.addColorStop(1, 'rgba(128,128,128,0)');
        ctx.globalAlpha = alpha;
        ctx.fillStyle = g;
        ctx.fillRect(-r, -r, r * 2, r * 2);
        ctx.restore();
      }
    }
  };

  for (let i = 0; i < 240; i++) {
    blob(rnd() * S, rnd() * S, 8 + rnd() * 26, palette[Math.floor(rnd() * palette.length)], 0.2 + rnd() * 0.26);
  }
  // Scree / gravel flecks.
  for (let i = 0; i < 420; i++) {
    blob(rnd() * S, rnd() * S, 0.8 + rnd() * 2.4, rnd() > 0.5 ? '#e0ddd0' : '#77786f', 0.26 + rnd() * 0.3);
  }
  // Broad soft patches (mossy vs stony ground).
  for (let i = 0; i < 46; i++) {
    blob(rnd() * S, rnd() * S, 14 + rnd() * 22, rnd() > 0.5 ? '#9aa38a' : '#c7c0ae', 0.14, 0.6 + rnd() * 0.8);
  }
  // Faint grass strokes.
  ctx.globalAlpha = 0.2;
  ctx.lineWidth = 1;
  for (let i = 0; i < 900; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    ctx.strokeStyle = rnd() > 0.5 ? '#e2dfcf' : '#6f7168';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rnd() - 0.5) * 3, y - 2 - rnd() * 4);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  return tex;
}

/** Soft radial glow — used for the sun sprite and mist/splash sprites. */
export function makeGlowTexture() {
  const S = 128;
  const canvas = makeCanvas(S, S);
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0.0, 'rgba(255,255,255,1)');
  g.addColorStop(0.16, 'rgba(255,250,240,0.85)');
  g.addColorStop(0.42, 'rgba(255,240,220,0.32)');
  g.addColorStop(0.72, 'rgba(255,230,210,0.08)');
  g.addColorStop(1.0, 'rgba(255,230,210,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Soft noise puff for the waterfall's rising spray (alpha carries the shape). */
export function makePuffTexture() {
  const S = 128;
  const canvas = makeCanvas(S, S);
  const ctx = canvas.getContext('2d');
  const rnd = mulberry32(4211);
  ctx.clearRect(0, 0, S, S);
  for (let i = 0; i < 26; i++) {
    const a = rnd() * Math.PI * 2;
    const d = rnd() * S * 0.26;
    const x = S / 2 + Math.cos(a) * d;
    const y = S / 2 + Math.sin(a) * d;
    const r = S * (0.12 + rnd() * 0.16);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(255,255,255,0.26)');
    g.addColorStop(0.6, 'rgba(255,255,255,0.08)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // Fade the border so tiles/sprites never show a square edge.
  const fade = ctx.createRadialGradient(S / 2, S / 2, S * 0.3, S / 2, S / 2, S * 0.5);
  fade.addColorStop(0, 'rgba(0,0,0,0)');
  fade.addColorStop(1, 'rgba(0,0,0,0.9)');
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, S, S);
  ctx.globalCompositeOperation = 'source-over';
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
