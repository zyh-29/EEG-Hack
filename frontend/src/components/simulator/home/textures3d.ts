/**
 * Procedural textures for the 3D house, drawn on canvases (no image files).
 * Each texture covers `userData.ft` feet; baked geometry gets world-space UVs
 * so a plank is the same size in every room.
 */
import * as THREE from "three";

function canvas(w: number, h = w) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!] as const;
}

function rng(seed: number) {
  let s = seed % 2147483647 || 1;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function shade(hex: number, f: number): string {
  const c = new THREE.Color(hex);
  c.multiplyScalar(f);
  return `#${c.getHexString()}`;
}

function finish(c: HTMLCanvasElement, ft: number): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.userData.ft = ft;
  return t;
}

/** Draw something that may cross the edges of a repeating size x size tile, so it carries on at the other side. */
function wrapped(g: CanvasRenderingContext2D, size: number, draw: () => void) {
  for (const dx of [-size, 0, size]) {
    for (const dy of [-size, 0, size]) {
      g.save();
      g.translate(dx, dy);
      draw();
      g.restore();
    }
  }
}

/** Soft round blotches, seamless across the tile. */
function blotches(g: CanvasRenderingContext2D, size: number, n: number, r: () => number, min: number, color: () => string) {
  for (let i = 0; i < n; i++) {
    g.fillStyle = color();
    const x = r() * size;
    const y = r() * size;
    const rad = min + r() * 40;
    wrapped(g, size, () => {
      g.beginPath();
      g.arc(x, y, rad, 0, Math.PI * 2);
      g.fill();
    });
  }
}

/** Hardwood boards running along x. 4 ft square. */
export function woodTexture(base: number, seed = 1): THREE.CanvasTexture {
  const [c, g] = canvas(512);
  const r = rng(seed);
  const rows = 10; // 0.4 ft (5 in) boards
  const rh = 512 / rows;
  for (let i = 0; i < rows; i++) {
    // Two boards per row, starting at a random point and wrapping round the tile's edge.
    const start = r() * 512;
    const first = 190 + r() * 132;
    const board = (x: number, len: number) => {
      const fill = shade(base, 0.86 + r() * 0.24);
      const grain = Array.from({ length: 5 }, () => i * rh + 4 + r() * (rh - 8));
      for (const at of [x - 512, x]) {
        g.fillStyle = fill;
        g.fillRect(at, i * rh, len, rh);
        g.globalAlpha = 0.12;
        g.strokeStyle = shade(base, 0.6);
        g.lineWidth = 1;
        grain.forEach((y0, k) => {
          g.beginPath();
          g.moveTo(at, y0);
          for (let s = 0; s <= len; s += 40) g.lineTo(at + s, y0 + Math.sin(s / 37 + k) * 2);
          g.stroke();
        });
        g.globalAlpha = 0.55;
        g.fillStyle = shade(base, 0.5);
        g.fillRect(at, i * rh, 2, rh);
        g.globalAlpha = 1;
      }
    };
    board(start, first);
    board((start + first) % 512, 512 - first);
    g.fillStyle = shade(base, 0.55);
    g.globalAlpha = 0.6;
    g.fillRect(0, i * rh, 512, 1.5);
    g.globalAlpha = 1;
  }
  return finish(c, 4);
}

/** Square tiles with grout. `per` tiles across 4 ft. */
export function tileTexture(base: number, grout: number, per = 4, seed = 2): THREE.CanvasTexture {
  const [c, g] = canvas(512);
  const r = rng(seed);
  const s = 512 / per;
  g.fillStyle = shade(grout, 1);
  g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < per; i++) {
    for (let j = 0; j < per; j++) {
      g.fillStyle = shade(base, 0.95 + r() * 0.08);
      g.fillRect(i * s + 2, j * s + 2, s - 4, s - 4);
      g.globalAlpha = 0.06;
      g.fillStyle = "#fff";
      g.fillRect(i * s + 2, j * s + 2, s - 4, (s - 4) * 0.4);
      g.globalAlpha = 1;
    }
  }
  return finish(c, 4);
}

/** Speckled carpet. */
export function carpetTexture(base: number, seed = 3): THREE.CanvasTexture {
  const [c, g] = canvas(256);
  const r = rng(seed);
  g.fillStyle = shade(base, 1);
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = shade(base, 0.78 + r() * 0.4);
    g.fillRect(r() * 256, r() * 256, 1.5, 1.5);
  }
  return finish(c, 3);
}

/** Concrete / pavement. */
export function concreteTexture(base: number, joints = true, seed = 4): THREE.CanvasTexture {
  const [c, g] = canvas(256);
  const r = rng(seed);
  g.fillStyle = shade(base, 1);
  g.fillRect(0, 0, 256, 256);
  g.globalAlpha = 0.05;
  blotches(g, 256, 60, r, 10, () => shade(base, 0.7 + r() * 0.6));
  g.globalAlpha = 1;
  for (let i = 0; i < 4000; i++) {
    g.fillStyle = shade(base, 0.8 + r() * 0.35);
    g.fillRect(r() * 256, r() * 256, 1, 1);
  }
  if (joints) {
    g.fillStyle = shade(base, 0.6);
    g.fillRect(0, 0, 256, 2);
    g.fillRect(0, 0, 2, 256);
  }
  return finish(c, 5);
}

/** Horizontal lap siding, 6 in boards. */
export function sidingTexture(base: number): THREE.CanvasTexture {
  const [c, g] = canvas(64, 256);
  const rows = 8;
  const rh = 256 / rows;
  for (let i = 0; i < rows; i++) {
    const grad = g.createLinearGradient(0, i * rh, 0, (i + 1) * rh);
    grad.addColorStop(0, shade(base, 0.86));
    grad.addColorStop(0.15, shade(base, 1.02));
    grad.addColorStop(1, shade(base, 0.97));
    g.fillStyle = grad;
    g.fillRect(0, i * rh, 64, rh);
    g.fillStyle = shade(base, 0.62);
    g.fillRect(0, (i + 1) * rh - 2, 64, 2);
  }
  return finish(c, 4);
}

/** Asphalt shingles. */
export function shingleTexture(base: number, seed = 5): THREE.CanvasTexture {
  const [c, g] = canvas(256);
  const r = rng(seed);
  // An even number of rows and a whole number of tabs, so the half-tab offset still works across the repeat.
  const rows = 8;
  const rh = 256 / rows;
  for (let i = 0; i < rows; i++) {
    g.fillStyle = shade(base, 0.6);
    g.fillRect(0, i * rh, 256, rh);
    for (let x = (i % 2) * 16; x < 256; x += 32) {
      g.fillStyle = shade(base, 0.8 + r() * 0.35);
      for (const at of [x - 256, x]) g.fillRect(at, i * rh, 31, rh);
    }
    g.fillStyle = shade(base, 0.45);
    g.fillRect(0, (i + 1) * rh - 3, 256, 3);
  }
  return finish(c, 4);
}

/** Lawn: greyish-green noise, tinted by the theme through the material colour. */
export function grassTexture(seed = 6): THREE.CanvasTexture {
  const [c, g] = canvas(256);
  const r = rng(seed);
  g.fillStyle = "#7fa25e";
  g.fillRect(0, 0, 256, 256);
  g.globalAlpha = 0.08;
  blotches(g, 256, 40, r, 12, () => (r() > 0.5 ? "#5f8a43" : "#9ab873"));
  g.globalAlpha = 1;
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = r() > 0.5 ? "#6b9350" : "#93b46c";
    g.fillRect(r() * 256, r() * 256, 1, 2);
  }
  return finish(c, 8);
}

/** Diagonal hatch for rooms no camera sees. */
export function hatchTexture(): THREE.CanvasTexture {
  const [c, g] = canvas(64);
  g.strokeStyle = "#fff";
  g.lineWidth = 7;
  for (let d = -64; d <= 128; d += 32) {
    g.beginPath();
    // Past both edges: a line ending on the edge leaves a notch in the stripe at every repeat.
    g.moveTo(d - 16, 80);
    g.lineTo(d + 80, -16);
    g.stroke();
  }
  return finish(c, 2.5);
}

/** A room name painted on the floor. Returns the texture and its width/height ratio. */
export function floorLabelTexture(name: string, sub: string | null): { tex: THREE.CanvasTexture; aspect: number } {
  const scale = 4;
  const font = `600 ${15 * scale}px system-ui, -apple-system, sans-serif`;
  const subFont = `500 ${11 * scale}px system-ui, -apple-system, sans-serif`;
  const [, mg] = canvas(8);
  mg.font = font;
  let w = mg.measureText(name).width;
  if (sub) {
    mg.font = subFont;
    w = Math.max(w, mg.measureText(sub).width);
  }
  const padX = 10 * scale;
  const W = Math.ceil(w + padX * 2);
  const H = (sub ? 46 : 30) * scale;
  const [c, g] = canvas(W, H);
  g.fillStyle = "rgba(255,255,255,0.82)";
  g.beginPath();
  g.roundRect(0, 0, W, H, 8 * scale);
  g.fill();
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = "#3a3a3c";
  g.font = font;
  g.fillText(name, W / 2, sub ? 16 * scale : H / 2);
  if (sub) {
    g.fillStyle = "#7a5fb0";
    g.font = subFont;
    g.fillText(sub, W / 2, 33 * scale);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return { tex, aspect: W / H };
}
