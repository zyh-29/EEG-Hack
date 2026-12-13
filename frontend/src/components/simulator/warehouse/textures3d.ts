/**
 * Procedural canvas textures for the 3D warehouse (no image files).
 * Each call makes a new texture, so whoever owns the material disposes it.
 */

import * as THREE from "three";

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  return [cv, cv.getContext("2d")!];
}

function tex(cv: HTMLCanvasElement, srgb = true, wrap = false): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(cv);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (wrap) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

/** Small deterministic PRNG so textures look the same on every load. */
export function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Draw something that may cross the edges of a repeating size x size tile, so it carries on at the other side. */
function wrapped(ctx: CanvasRenderingContext2D, size: number, draw: () => void) {
  for (const dx of [-size, 0, size]) {
    for (const dy of [-size, 0, size]) {
      ctx.save();
      ctx.translate(dx, dy);
      draw();
      ctx.restore();
    }
  }
}

/** Speckle a canvas region with soft noise. */
function noise(ctx: CanvasRenderingContext2D, w: number, h: number, n: number, alpha: number, seed: number, light = "255,255,255", dark = "0,0,0") {
  const r = rng(seed);
  for (let i = 0; i < n; i++) {
    const x = r() * w;
    const y = r() * h;
    const s = 0.5 + r() * 2.5;
    ctx.fillStyle = `rgba(${r() < 0.5 ? light : dark},${(r() * alpha).toFixed(3)})`;
    ctx.fillRect(x, y, s, s);
  }
}

/** A corrugated cardboard carton side: kraft, tape down the middle, a shipping label. */
export function cartonTexture(): THREE.CanvasTexture {
  const [cv, ctx] = canvas(128, 128);
  ctx.fillStyle = "#c39a64";
  ctx.fillRect(0, 0, 128, 128);
  noise(ctx, 128, 128, 900, 0.08, 7, "255,240,210", "70,40,10");
  // Flap seam and darker edges
  ctx.fillStyle = "rgba(90,55,20,0.25)";
  ctx.fillRect(0, 0, 128, 3);
  ctx.fillRect(0, 125, 128, 3);
  ctx.fillRect(0, 0, 3, 128);
  ctx.fillRect(125, 0, 3, 128);
  // Tape
  ctx.fillStyle = "rgba(214,178,120,0.95)";
  ctx.fillRect(54, 0, 20, 128);
  ctx.fillStyle = "rgba(255,255,255,0.18)";
  ctx.fillRect(56, 0, 4, 128);
  // Label with a barcode
  ctx.fillStyle = "#f6f4ef";
  ctx.fillRect(82, 80, 36, 30);
  ctx.fillStyle = "#222";
  const r = rng(3);
  for (let x = 85; x < 115; x += 1 + Math.floor(r() * 2)) if (r() > 0.4) ctx.fillRect(x, 96, 1, 11);
  ctx.fillRect(85, 84, 22, 2);
  ctx.fillRect(85, 89, 15, 2);
  // "This side up" arrows
  ctx.strokeStyle = "rgba(40,30,20,0.55)";
  ctx.lineWidth = 2;
  for (const x of [14, 26]) {
    ctx.beginPath();
    ctx.moveTo(x, 30);
    ctx.lineTo(x, 14);
    ctx.moveTo(x - 4, 19);
    ctx.lineTo(x, 13);
    ctx.lineTo(x + 4, 19);
    ctx.stroke();
  }
  return tex(cv);
}

/** Welded wire decking: transparent between wires, with two support channels. */
export function wireDeckTexture(): THREE.CanvasTexture {
  const [cv, ctx] = canvas(128, 64);
  // Gaps are the wire colour at almost no opacity, so shrinking the texture doesn't blend in black.
  ctx.fillStyle = "rgba(201,204,209,0.02)";
  ctx.fillRect(0, 0, 128, 64);
  ctx.fillStyle = "#c9ccd1";
  for (let x = 0; x < 128; x += 8) ctx.fillRect(x, 0, 2, 64);
  for (let y = 0; y < 64; y += 16) ctx.fillRect(0, y, 128, 2);
  ctx.fillStyle = "#9da2aa";
  for (const x of [30, 94]) ctx.fillRect(x, 0, 5, 64);
  ctx.fillRect(0, 0, 128, 3);
  ctx.fillRect(0, 61, 128, 3);
  const t = tex(cv);
  t.anisotropy = 8;
  return t;
}

/** Polished concrete with mottling; tiles every 8 m. */
export function concreteTexture(dark: boolean): THREE.CanvasTexture {
  const [cv, ctx] = canvas(512, 512);
  ctx.fillStyle = dark ? "#3d3e43" : "#c9c6bf";
  ctx.fillRect(0, 0, 512, 512);
  const r = rng(11);
  for (let i = 0; i < 160; i++) {
    const x = r() * 512;
    const y = r() * 512;
    const rad = 20 + r() * 80;
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    const c = r() < 0.5 ? (dark ? "255,255,255" : "255,255,255") : "0,0,0";
    g.addColorStop(0, `rgba(${c},${(0.02 + r() * 0.04).toFixed(3)})`);
    g.addColorStop(1, `rgba(${c},0)`);
    ctx.fillStyle = g;
    wrapped(ctx, 512, () => ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2));
  }
  noise(ctx, 512, 512, 9000, 0.07, 13);
  // Tyre scuffs
  ctx.strokeStyle = dark ? "rgba(0,0,0,0.12)" : "rgba(30,30,30,0.05)";
  ctx.lineWidth = 6;
  for (let i = 0; i < 10; i++) {
    const x = r() * 512;
    const y = r() * 512;
    const [ax, ay, bx, by] = [0, 0, 0, 0].map(() => r() * 200 - 100);
    const [ex, ey] = [0, 0].map(() => r() * 300 - 150);
    wrapped(ctx, 512, () => {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.bezierCurveTo(x + ax, y + ay, x + bx, y + by, x + ex, y + ey);
      ctx.stroke();
    });
  }
  return tex(cv, true, true);
}

/** Insulated metal wall panel: vertical ribs. Repeats every metre horizontally. */
export function claddingTexture(dark: boolean): THREE.CanvasTexture {
  const [cv, ctx] = canvas(64, 64);
  ctx.fillStyle = dark ? "#34363c" : "#e4e3df";
  ctx.fillRect(0, 0, 64, 64);
  for (let x = 0; x < 64; x += 16) {
    ctx.fillStyle = dark ? "rgba(255,255,255,0.07)" : "rgba(255,255,255,0.6)";
    ctx.fillRect(x, 0, 3, 64);
    ctx.fillStyle = dark ? "rgba(0,0,0,0.3)" : "rgba(0,0,0,0.12)";
    ctx.fillRect(x + 3, 0, 2, 64);
  }
  return tex(cv, true, true);
}

/** Roll-up door slats; repeats every ~1.2 m vertically. */
export function slatTexture(dark: boolean): THREE.CanvasTexture {
  const [cv, ctx] = canvas(16, 64);
  ctx.fillStyle = dark ? "#6b7280" : "#a8b0bb";
  ctx.fillRect(0, 0, 16, 64);
  for (let y = 0; y < 64; y += 8) {
    ctx.fillStyle = "rgba(255,255,255,0.35)";
    ctx.fillRect(0, y, 16, 1);
    ctx.fillStyle = "rgba(0,0,0,0.3)";
    ctx.fillRect(0, y + 6, 16, 2);
  }
  return tex(cv, true, true);
}

/** Trailer side: white panels with logistic-post seams every 0.6 m. */
export function trailerTexture(): THREE.CanvasTexture {
  const [cv, ctx] = canvas(64, 128);
  ctx.fillStyle = "#f2f2ef";
  ctx.fillRect(0, 0, 64, 128);
  ctx.fillStyle = "rgba(0,0,0,0.12)";
  ctx.fillRect(0, 0, 3, 128);
  ctx.fillStyle = "rgba(0,0,0,0.05)";
  for (let y = 4; y < 128; y += 10) ctx.fillRect(1, y, 2, 2);
  ctx.fillStyle = "rgba(0,0,0,0.1)";
  ctx.fillRect(0, 0, 64, 4);
  ctx.fillRect(0, 122, 64, 6);
  return tex(cv, true, true);
}

/** Diagonal yellow/black hazard stripes. */
export function hazardTexture(): THREE.CanvasTexture {
  const [cv, ctx] = canvas(64, 16);
  ctx.fillStyle = "#f2c200";
  ctx.fillRect(0, 0, 64, 16);
  ctx.fillStyle = "#1b1b1b";
  for (let x = -16; x < 80; x += 16) {
    ctx.beginPath();
    ctx.moveTo(x, 16);
    ctx.lineTo(x + 8, 16);
    ctx.lineTo(x + 16, 0);
    ctx.lineTo(x + 8, 0);
    ctx.closePath();
    ctx.fill();
  }
  return tex(cv, true, true);
}

/** Text on a plate, e.g. a bay or aisle sign. Cells are laid out left to right. */
export function signTexture(cells: string[], opts: { bg: string; fg: string; px?: number; cellW?: number; border?: string; plate?: number }): THREE.CanvasTexture {
  const px = opts.px ?? 48;
  const cellW = opts.cellW ?? px * 2;
  const [cv, ctx] = canvas(Math.min(4096, cellW * cells.length), px);
  const w = cv.width / cells.length;
  ctx.fillStyle = opts.bg;
  if (opts.plate) {
    // Separate label plates with clear gaps between them
    const pw = w * opts.plate;
    cells.forEach((_, i) => ctx.fillRect(i * w + (w - pw) / 2, 0, pw, px));
  } else ctx.fillRect(0, 0, cv.width, px);
  ctx.fillStyle = opts.fg;
  ctx.font = `700 ${Math.round(px * 0.62)}px -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  cells.forEach((c, i) => {
    const pw = opts.plate ? w * opts.plate : w;
    if (opts.border) {
      ctx.strokeStyle = opts.border;
      ctx.lineWidth = 2;
      ctx.strokeRect(i * w + (w - pw) / 2 + 2, 2, pw - 4, px - 4);
    }
    ctx.fillText(c, i * w + w / 2, px / 2 + 1, pw - 8);
  });
  const t = tex(cv);
  t.anisotropy = 8;
  return t;
}
