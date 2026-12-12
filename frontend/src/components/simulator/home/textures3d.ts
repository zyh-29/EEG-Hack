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

/** Hardwood boards running along x. 4 ft square. */
export function woodTexture(base: number, seed = 1): THREE.CanvasTexture {
  const [c, g] = canvas(512);
  const r = rng(seed);
  const rows = 10; // 0.4 ft (5 in) boards
  const rh = 512 / rows;
  for (let i = 0; i < rows; i++) {
    let x = -r() * 300;
    while (x < 512) {
      const len = 180 + r() * 260;
      g.fillStyle = shade(base, 0.86 + r() * 0.24);
      g.fillRect(x, i * rh, len, rh);
      // grain
      g.globalAlpha = 0.12;
      for (let k = 0; k < 5; k++) {
        g.strokeStyle = shade(base, 0.6);
        g.lineWidth = 1;
        g.beginPath();
        const y0 = i * rh + 4 + r() * (rh - 8);
        g.moveTo(x, y0);
        for (let s = 0; s <= len; s += 40) g.lineTo(x + s, y0 + Math.sin(s / 37 + k) * 2);
        g.stroke();
      }
      g.globalAlpha = 0.55;
      g.fillStyle = shade(base, 0.5);
      g.fillRect(x, i * rh, 2, rh);
      g.globalAlpha = 1;
      x += len;
    }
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
  for (let i = 0; i < 60; i++) {
    g.globalAlpha = 0.05;
    g.fillStyle = shade(base, 0.7 + r() * 0.6);
    g.beginPath();
    g.arc(r() * 256, r() * 256, 10 + r() * 40, 0, Math.PI * 2);
    g.fill();
  }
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
  const rows = 9;
  const rh = 256 / rows;
  for (let i = 0; i < rows; i++) {
    const off = (i % 2) * 18;
    for (let x = -off; x < 256; x += 36) {
      g.fillStyle = shade(base, 0.8 + r() * 0.35);
      g.fillRect(x, i * rh, 35, rh);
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
  for (let i = 0; i < 40; i++) {
    g.globalAlpha = 0.08;
    g.fillStyle = r() > 0.5 ? "#5f8a43" : "#9ab873";
    g.beginPath();
    g.arc(r() * 256, r() * 256, 12 + r() * 40, 0, Math.PI * 2);
    g.fill();
  }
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
    g.moveTo(d, 64);
    g.lineTo(d + 64, 0);
    g.stroke();
  }
  return finish(c, 2.5);
}

/** A room name painted on the floor. Returns the texture and its width/height ratio. */
export function floorLabelTexture(name: string, sub: string | null): { tex: THREE.CanvasTexture; aspect: number } {
  const scale = 4;
  const font = `600 ${15 * scale}px system-ui, -apple-system, sans-serif`;
  const subFont = `500 ${11 * scale}px system-ui, -apple-system, sans-serif`;
  const [m, mg] = canvas(8);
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
