/**
 * Canvas drawing for the store: floor plan, cameras, heat, shoppers.
 * Everything is drawn in CSS pixels; `cell` is the size of one grid cell.
 */
import type { Camera, Kiosk, Shelf, StoreLayout } from "./layout";
import type { AlertLevel, Shopper, StoreSim } from "./engine";
import { darkQuery } from "@/lib/theme";

export interface Theme {
  dark: boolean;
  bg: string;
  floor: string;
  grid: string;
  wall: string;
  shelf: string;
  shelfEdge: string;
  counter: string;
  fg: string;
  subtle: string;
  accent: string;
  success: string;
  warning: string;
  danger: string;
}

/** Colours from the page's design tokens, so the plan follows light and dark mode. */
export function readTheme(el: Element): Theme {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const dark = typeof window !== "undefined" && darkQuery().matches;
  return {
    dark,
    bg: v("--bg", "#f2f2f7"),
    floor: dark ? "#16161a" : "#fbfbfd",
    grid: dark ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.05)",
    wall: dark ? "#8e8e93" : "#3a3a3c",
    shelf: dark ? "#2c2c30" : "#e6e6ea",
    shelfEdge: dark ? "#48484e" : "#c7c7cc",
    counter: dark ? "#3a3a40" : "#d1d1d6",
    fg: v("--fg", "#1d1d1f"),
    subtle: v("--subtle", "#6e6e73"),
    accent: v("--accent", "#0071e3"),
    success: v("--success", "#1f7a35"),
    warning: v("--warning", "#a34a00"),
    danger: v("--danger", "#d70015"),
  };
}

export interface FloorOptions {
  cell: number;
  theme: Theme;
  stock?: (productId: string) => number;
  showGrid?: boolean;
  showCones?: boolean;
  showCameras?: boolean;
  /** Shelf or camera id to outline. */
  selected?: string | null;
  /** Shelf id and section (0-based) to highlight, for the kiosk. */
  highlight?: { shelfId: string; section: number } | null;
  /** Dim everything but the highlighted shelf. */
  dimOthers?: boolean;
  /** The cameras as they point now (they turn during an alert); the layout's by default. */
  cameras?: Camera[];
  /** Cameras following a flagged person, and the colour to draw them in. */
  tracking?: Set<string>;
  trackingColor?: string;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2)));
}

/** Rectangle of the n-th of `count` sections along a shelf, in cells. */
export function sectionRect(shelf: Shelf, i: number, count: number) {
  const vertical = shelf.h >= shelf.w;
  const len = vertical ? shelf.h : shelf.w;
  const a = (len * i) / count;
  const b = (len * (i + 1)) / count;
  return vertical
    ? { x: shelf.x, y: shelf.y + a, w: shelf.w, h: b - a }
    : { x: shelf.x + a, y: shelf.y, w: b - a, h: shelf.h };
}

/** Where each aisle's label goes: above the middle of its shelves. */
export function aisleLabelSpots(layout: StoreLayout): { aisle: number; x: number; top: number; bottom: number }[] {
  const by = new Map<number, Shelf[]>();
  for (const s of layout.shelves) by.set(s.aisle, [...(by.get(s.aisle) ?? []), s]);
  return [...by.entries()].map(([aisle, shelves]) => {
    const minX = Math.min(...shelves.map((s) => s.x));
    const maxX = Math.max(...shelves.map((s) => s.x + s.w));
    return {
      aisle,
      x: (minX + maxX) / 2,
      top: Math.min(...shelves.map((s) => s.y)),
      bottom: Math.max(...shelves.map((s) => s.y + s.h)),
    };
  });
}

export function drawCone(ctx: CanvasRenderingContext2D, cam: Camera, cell: number, theme: Theme, strong = false, tint = theme.accent) {
  const a0 = ((cam.angle - cam.fov / 2) * Math.PI) / 180;
  const a1 = ((cam.angle + cam.fov / 2) * Math.PI) / 180;
  const cx = cam.x * cell;
  const cy = cam.y * cell;
  const r = cam.range * cell;
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  grad.addColorStop(0, withAlpha(tint, strong ? 0.28 : 0.16));
  grad.addColorStop(1, withAlpha(tint, 0.02));
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.arc(cx, cy, r, a0, a1);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = withAlpha(tint, strong ? 0.6 : 0.25);
  ctx.lineWidth = 1;
  ctx.stroke();
}

export function drawCameraIcon(ctx: CanvasRenderingContext2D, cam: Camera, cell: number, theme: Theme, selected: boolean, label = true) {
  const cx = cam.x * cell;
  const cy = cam.y * cell;
  const s = Math.max(7, cell * 0.42);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((cam.angle * Math.PI) / 180);
  roundRect(ctx, -s * 0.7, -s * 0.5, s * 1.2, s, s * 0.25);
  ctx.fillStyle = theme.dark ? "#f5f5f7" : "#1d1d1f";
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(s * 0.5, -s * 0.3);
  ctx.lineTo(s * 0.95, -s * 0.5);
  ctx.lineTo(s * 0.95, s * 0.5);
  ctx.lineTo(s * 0.5, s * 0.3);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.arc(-s * 0.35, -s * 0.15, s * 0.12, 0, Math.PI * 2);
  ctx.fillStyle = theme.danger;
  ctx.fill();
  ctx.restore();
  if (selected) {
    ctx.beginPath();
    ctx.arc(cx, cy, s * 1.25, 0, Math.PI * 2);
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (label && cell >= 14) {
    ctx.font = `600 ${Math.max(9, cell * 0.42)}px ui-monospace, "SF Mono", Menlo, monospace`;
    ctx.fillStyle = theme.subtle;
    const below = cam.y < 3;
    ctx.textAlign = cam.x < 4 ? "left" : cam.x > 30 ? "right" : "center";
    ctx.textBaseline = below ? "top" : "bottom";
    ctx.fillText(cam.name.toUpperCase(), cx + (cam.x < 4 ? s : cam.x > 30 ? -s : 0), cy + (below ? s * 0.9 : -s * 0.9));
  }
}

export function withAlpha(color: string, alpha: number): string {
  const c = color.trim();
  if (c.startsWith("#")) {
    let hex = c.slice(1);
    if (hex.length === 3) hex = hex.replace(/./g, (m) => m + m);
    const n = parseInt(hex.slice(0, 6), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }
  const m = c.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3);
    return `rgba(${parts.join(",")},${alpha})`;
  }
  return c;
}

/** A kiosk: a small blue tile with an "i", and a tick on the side the screen faces. */
export function drawKiosk(ctx: CanvasRenderingContext2D, k: Kiosk, cell: number, theme: Theme, selected: boolean) {
  const cx = (k.x + 0.5) * cell;
  const cy = (k.y + 0.5) * cell;
  const s = Math.max(7, cell * 0.6);
  const a = (k.facing * Math.PI) / 180;
  ctx.beginPath();
  ctx.moveTo(cx + Math.cos(a) * s * 1.55, cy + Math.sin(a) * s * 1.55);
  ctx.lineTo(cx + Math.cos(a + 0.6) * s * 1.05, cy + Math.sin(a + 0.6) * s * 1.05);
  ctx.lineTo(cx + Math.cos(a - 0.6) * s * 1.05, cy + Math.sin(a - 0.6) * s * 1.05);
  ctx.closePath();
  ctx.fillStyle = theme.accent;
  ctx.fill();
  roundRect(ctx, cx - s, cy - s, s * 2, s * 2, s * 0.45);
  ctx.fill();
  ctx.strokeStyle = selected ? theme.fg : "#fff";
  ctx.lineWidth = selected ? 2.5 : 1.25;
  ctx.stroke();
  ctx.fillStyle = "#fff";
  ctx.font = `800 ${s * 1.5}px Georgia, serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("i", cx, cy + s * 0.08);
}

/** "You are here": a pulsing dot with an arrow for the way the customer is looking. */
export function drawYouAreHere(ctx: CanvasRenderingContext2D, x: number, y: number, heading: number, cell: number, theme: Theme, t: number) {
  const cx = x * cell;
  const cy = y * cell;
  const r = Math.max(7, cell * 0.5);
  const pulse = (t * 0.8) % 1;
  ctx.beginPath();
  ctx.arc(cx, cy, r * (1 + pulse * 1.6), 0, Math.PI * 2);
  ctx.fillStyle = withAlpha(theme.success, 0.35 * (1 - pulse));
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = theme.success;
  ctx.fill();
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((heading * Math.PI) / 180);
  ctx.beginPath();
  ctx.moveTo(r * 0.6, 0);
  ctx.lineTo(-r * 0.4, r * 0.45);
  ctx.lineTo(-r * 0.15, 0);
  ctx.lineTo(-r * 0.4, -r * 0.45);
  ctx.closePath();
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.restore();
  // The words, below the dot, kept inside the map.
  ctx.font = "700 12px -apple-system, system-ui, sans-serif";
  const w = ctx.measureText("You are here").width + 14;
  const W = ctx.canvas.clientWidth;
  const H = ctx.canvas.clientHeight;
  const lx = Math.max(3, Math.min(W - w - 3, cx - w / 2));
  const ly = cy + r + 26 > H ? cy - r - 26 : cy + r + 6;
  roundRect(ctx, lx, ly, w, 20, 10);
  ctx.fillStyle = theme.success;
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("You are here", lx + w / 2, ly + 10.5);
}

/** Walls, doors, shelves, counters, kiosks and cameras. */
export function drawFloor(ctx: CanvasRenderingContext2D, layout: StoreLayout, o: FloorOptions) {
  const { cell, theme } = o;
  const W = layout.w * cell;
  const H = layout.h * cell;
  ctx.fillStyle = theme.floor;
  ctx.fillRect(0, 0, W, H);

  if (o.showGrid) {
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 1; x < layout.w; x++) {
      ctx.moveTo(Math.round(x * cell) + 0.5, 0);
      ctx.lineTo(Math.round(x * cell) + 0.5, H);
    }
    for (let y = 1; y < layout.h; y++) {
      ctx.moveTo(0, Math.round(y * cell) + 0.5);
      ctx.lineTo(W, Math.round(y * cell) + 0.5);
    }
    ctx.stroke();
  }

  // Department zones, tinted, with their names.
  for (const d of layout.departments ?? []) {
    ctx.fillStyle = `hsl(${d.hue} 60% ${theme.dark ? "40%" : "55%"} / ${theme.dark ? 0.12 : 0.09})`;
    for (const z of d.zones) {
      roundRect(ctx, z.x * cell, z.y * cell, z.w * cell, z.h * cell, cell * 0.6);
      ctx.fill();
    }
  }

  // Walls, leaving gaps for the doors.
  ctx.fillStyle = theme.wall;
  ctx.fillRect(0, 0, W, cell * 0.5);
  ctx.fillRect(0, 0, cell * 0.5, H);
  ctx.fillRect(W - cell * 0.5, 0, cell * 0.5, H);
  const doors = [...layout.doors].sort((a, b) => a.x - b.x);
  let x0 = 0;
  for (const d of doors) {
    ctx.fillRect(x0 * cell, H - cell * 0.5, (d.x - x0) * cell, cell * 0.5);
    x0 = d.x + d.w;
  }
  ctx.fillRect(x0 * cell, H - cell * 0.5, (layout.w - x0) * cell, cell * 0.5);
  for (const d of doors) {
    const cx = (d.x + d.w / 2) * cell;
    ctx.fillStyle = d.kind === "entrance" ? theme.success : theme.subtle;
    ctx.font = `700 ${Math.max(8, cell * 0.42)}px -apple-system, system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(d.kind === "entrance" ? "ENTRANCE ↑" : "EXIT ↓", cx, H - cell * 0.95);
    ctx.fillStyle = theme.wall;
  }

  const smallFont = (weight: number, k = 0.42) => `${weight} ${Math.max(8, cell * k)}px -apple-system, system-ui, sans-serif`;

  // Checkout lanes and self-checkout stations.
  for (const c of layout.counters) {
    roundRect(ctx, c.x * cell + 1, c.y * cell + 1, c.w * cell - 2, c.h * cell - 2, cell * 0.2);
    ctx.fillStyle = theme.counter;
    ctx.fill();
    if (c.label) {
      ctx.fillStyle = theme.subtle;
      ctx.font = smallFont(600, 0.6);
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillText(c.label, (c.x + c.w / 2 + 0.5) * cell, (c.y + c.h) * cell + 3);
    }
  }

  // Service desks, café.
  for (const f of layout.fixtures ?? []) {
    roundRect(ctx, f.x * cell + 1, f.y * cell + 1, f.w * cell - 2, f.h * cell - 2, cell * 0.25);
    ctx.fillStyle = theme.dark ? "#3a3340" : "#ddd6e6";
    ctx.fill();
    if (f.label) {
      ctx.fillStyle = theme.subtle;
      ctx.font = smallFont(600, 0.6);
      ctx.textAlign = "center";
      const below = f.y < 3;
      ctx.textBaseline = below ? "top" : "bottom";
      ctx.fillText(f.label, (f.x + f.w / 2) * cell, (below ? f.y + f.h : f.y) * cell + (below ? 3 : -3));
    }
  }

  // Shelves, each product section tinted by how full it is.
  for (const s of layout.shelves) {
    const dim = o.dimOthers && o.highlight && o.highlight.shelfId !== s.id;
    ctx.globalAlpha = dim ? 0.45 : 1;
    const rack = s.kind === "rack";
    if (rack) {
      ctx.beginPath();
      ctx.ellipse((s.x + s.w / 2) * cell, (s.y + s.h / 2) * cell, (s.w * cell) / 2 - 1, (s.h * cell) / 2 - 1, 0, 0, Math.PI * 2);
    } else roundRect(ctx, s.x * cell + 1, s.y * cell + 1, s.w * cell - 2, s.h * cell - 2, cell * 0.18);
    ctx.fillStyle = s.kind === "fridge" ? (theme.dark ? "#1f3340" : "#d7ecf7") : theme.shelf;
    ctx.fill();
    ctx.strokeStyle = o.selected === s.id ? theme.accent : theme.shelfEdge;
    ctx.lineWidth = o.selected === s.id ? 2 : 1;
    ctx.stroke();
    const n = s.products.length;
    s.products.forEach((p, i) => {
      const r = sectionRect(s, i, n);
      const left = o.stock ? o.stock(p.id) : p.stock;
      const ratio = p.max > 0 ? left / p.max : 0;
      const color = left <= 0 ? theme.danger : ratio <= 0.25 ? theme.warning : theme.success;
      const hl = o.highlight && o.highlight.shelfId === s.id && o.highlight.section === i;
      ctx.fillStyle = withAlpha(color, hl ? 0.9 : left <= 0 ? 0.5 : 0.22);
      const inset = Math.min(2.5, cell * 0.15);
      if (rack) {
        ctx.beginPath();
        ctx.ellipse((r.x + r.w / 2) * cell, (r.y + r.h / 2) * cell, (r.w * cell) / 2 - inset - 1, (r.h * cell) / 2 - inset - 1, 0, 0, Math.PI * 2);
      } else roundRect(ctx, r.x * cell + inset, r.y * cell + inset, r.w * cell - inset * 2, r.h * cell - inset * 2, cell * 0.12);
      ctx.fill();
    });
    ctx.globalAlpha = 1;
  }
  if (o.selected) {
    const s = layout.shelves.find((x) => x.id === o.selected);
    if (s) {
      roundRect(ctx, s.x * cell - 1, s.y * cell - 1, s.w * cell + 2, s.h * cell + 2, cell * 0.2);
      ctx.strokeStyle = theme.accent;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
  }

  // Department names, then aisle signs.
  for (const d of layout.departments ?? []) {
    const z = d.zones[0];
    if (!z) continue;
    ctx.font = smallFont(800, 0.62);
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = `hsl(${d.hue} 55% ${theme.dark ? "68%" : "32%"})`;
    ctx.fillText(d.name.toUpperCase(), z.x * cell + 3, z.y * cell + 2);
  }
  for (const a of aisleLabelSpots(layout)) {
    const code = layout.aisles.find((x) => x.id === a.aisle)?.code || String(a.aisle);
    const y = a.bottom + 0.9;
    if (y > layout.h - 1.5) continue;
    const r = Math.max(6.5, cell * 0.48);
    ctx.font = `700 ${r * 1.05}px -apple-system, system-ui, sans-serif`;
    const tw = Math.max(r * 2, ctx.measureText(code).width + r);
    roundRect(ctx, a.x * cell - tw / 2, y * cell - r, tw, r * 2, r);
    ctx.fillStyle = theme.accent;
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(code, a.x * cell, y * cell + 0.5);
  }

  for (const k of layout.kiosks) drawKiosk(ctx, k, cell, theme, o.selected === k.id);
  const cams = o.cameras ?? layout.cameras;
  if (o.showCones) for (const c of cams) {
    const on = !!o.tracking?.has(c.id);
    drawCone(ctx, c, cell, theme, on || o.selected === c.id, on ? (o.trackingColor ?? theme.danger) : theme.accent);
  }
  if (o.showCameras !== false) for (const c of cams) drawCameraIcon(ctx, c, cell, theme, o.selected === c.id);
}

/** Colour ramp for the heat map: clear to amber to red. */
function heatColor(t: number): [number, number, number, number] {
  const a = Math.min(1, t * 1.4) * 0.78;
  if (t < 0.5) {
    const k = t / 0.5;
    return [255, Math.round(214 - 40 * k), Math.round(10 * (1 - k)), a];
  }
  const k = (t - 0.5) / 0.5;
  return [255, Math.round(174 - 150 * k), 0, a];
}

/** Paints the heat map into a small canvas (one pixel per cell); draw it scaled up for a soft look. */
export function paintHeat(target: HTMLCanvasElement, sim: StoreSim) {
  const { w, h } = sim.layout;
  if (target.width !== w || target.height !== h) {
    target.width = w;
    target.height = h;
  }
  const ctx = target.getContext("2d");
  if (!ctx) return;
  let max = 0;
  for (let i = 0; i < sim.heat.length; i++) if (sim.heat[i] > max) max = sim.heat[i];
  const img = ctx.createImageData(w, h);
  if (max > 0) {
    const norm = Math.sqrt(max);
    for (let i = 0; i < sim.heat.length; i++) {
      const v = sim.heat[i];
      if (v <= 0) continue;
      const [r, g, b, a] = heatColor(Math.sqrt(v) / norm);
      img.data[i * 4] = r;
      img.data[i * 4 + 1] = g;
      img.data[i * 4 + 2] = b;
      img.data[i * 4 + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** Shoppers with an open alert, and how serious it is. */
export type Flagged = ReadonlyMap<number, AlertLevel>;

/** Amber for a warning, red when someone is about to leave without paying. */
export const ALERT_COLOR: Record<AlertLevel, string> = { warning: "#ff9f0a", severe: "#ff1a1a" };

export interface ShopperDrawOptions {
  cell: number;
  theme: Theme;
  detections: boolean;
  flagged: Flagged;
  time: number;
}

export function drawShoppers(ctx: CanvasRenderingContext2D, shoppers: Shopper[], o: ShopperDrawOptions) {
  const { cell, theme } = o;
  const r = Math.max(3.5, cell * 0.3);
  for (const s of shoppers) {
    const x = (s.x + s.ox) * cell;
    const y = (s.y + s.oy) * cell;
    const level = o.flagged.get(s.id);
    if (level) {
      // A bright halo that pulses, so the person stands out at any zoom.
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 160);
      ctx.beginPath();
      ctx.arc(x, y, r * (2.6 + pulse), 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(ALERT_COLOR[level], 0.22 + 0.18 * pulse);
      ctx.fill();
    }
    if (s.backpack) {
      roundRect(ctx, x - r * 0.75, y + r * 0.35, r * 1.5, r * 0.95, r * 0.3);
      ctx.fillStyle = theme.dark ? "#a0703c" : "#7a4f24";
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = level ? ALERT_COLOR[level] : `hsl(${s.hue} ${theme.dark ? "45% 62%" : "45% 48%"})`;
    ctx.fill();
    ctx.strokeStyle = theme.dark ? "rgba(0,0,0,0.6)" : "rgba(255,255,255,0.9)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    if (s.action === "browse" || s.action === "conceal") {
      ctx.beginPath();
      ctx.arc(x, y, r + 2.5, 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha(theme.fg, 0.35);
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }
  if (!o.detections) return;
  const font = Math.max(8, Math.min(11, cell * 0.5));
  ctx.font = `600 ${font}px ui-monospace, "SF Mono", Menlo, monospace`;
  ctx.textBaseline = "bottom";
  ctx.textAlign = "left";
  for (const s of shoppers) {
    const flagged = o.flagged.get(s.id);
    if (!s.seenBy && !flagged) continue;
    const x = (s.x + s.ox) * cell;
    const y = (s.y + s.oy) * cell;
    const half = r * 1.75;
    const color = flagged ? (flagged === "severe" ? theme.danger : ALERT_COLOR.warning) : theme.success;
    ctx.strokeStyle = color;
    ctx.lineWidth = flagged ? 2 : 1.25;
    ctx.strokeRect(x - half, y - half, half * 2, half * 2.1);
    if (!flagged) continue; // the box says enough
    const label = `Flagged #${s.id}`;
    const tw = ctx.measureText(label).width + 6;
    ctx.fillStyle = color;
    ctx.fillRect(x - half, y - half - font - 3, tw, font + 3);
    ctx.fillStyle = flagged === "severe" ? "#fff" : "#000";
    ctx.fillText(label, x - half + 3, y - half - 1);
  }
}

/** Pulsing marker where an alert happened. */
export function drawAlertMarker(ctx: CanvasRenderingContext2D, x: number, y: number, cell: number, color: string, t: number) {
  const pulse = (t * 1.5) % 1;
  ctx.beginPath();
  ctx.arc(x * cell, y * cell, cell * (0.8 + pulse * 1.8), 0, Math.PI * 2);
  ctx.strokeStyle = withAlpha(color, 1 - pulse);
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x * cell, y * cell, cell * 0.9, 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.stroke();
}

/** A route as a thick line with a moving dash, ending in a pin. */
export function drawRoute(ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[], cell: number, theme: Theme, t: number) {
  if (pts.length < 2) return;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x * cell, p.y * cell) : ctx.lineTo(p.x * cell, p.y * cell)));
  ctx.strokeStyle = withAlpha(theme.accent, 0.25);
  ctx.lineWidth = Math.max(6, cell * 0.55);
  ctx.stroke();
  ctx.setLineDash([cell * 0.5, cell * 0.5]);
  ctx.lineDashOffset = -t * cell * 2;
  ctx.strokeStyle = theme.accent;
  ctx.lineWidth = Math.max(3, cell * 0.22);
  ctx.stroke();
  ctx.restore();
  const start = pts[0];
  const end = pts[pts.length - 1];
  ctx.beginPath();
  ctx.arc(start.x * cell, start.y * cell, Math.max(6, cell * 0.45), 0, Math.PI * 2);
  ctx.fillStyle = theme.success;
  ctx.fill();
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2;
  ctx.stroke();
  const pr = Math.max(8, cell * 0.6);
  ctx.beginPath();
  ctx.arc(end.x * cell, end.y * cell - pr * 0.9, pr, Math.PI * 0.85, Math.PI * 2.15);
  ctx.lineTo(end.x * cell, end.y * cell + pr * 0.2);
  ctx.closePath();
  ctx.fillStyle = theme.danger;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(end.x * cell, end.y * cell - pr * 0.9, pr * 0.4, 0, Math.PI * 2);
  ctx.fillStyle = "#fff";
  ctx.fill();
}

/**
 * A 240 x 180 "camera still" of an alert: the floor plan and shoppers around the spot,
 * drawn fresh (so it works whichever view is on screen). Returns null if drawing fails.
 */
export function alertSnapshot(
  layout: StoreLayout,
  shoppers: Shopper[],
  theme: Theme,
  e: { x: number; y: number; cameraName: string; label: string },
  flagged: Flagged,
): HTMLCanvasElement | null {
  try {
    const snap = document.createElement("canvas");
    snap.width = 240;
    snap.height = 180;
    const ctx = snap.getContext("2d");
    if (!ctx) return null;
    const cell = 30;
    const ox = Math.max(0, Math.min(layout.w * cell - 240, e.x * cell - 120));
    const oy = Math.max(0, Math.min(layout.h * cell - 180, e.y * cell - 90));
    ctx.save();
    ctx.translate(-ox, -oy);
    drawFloor(ctx, layout, { cell, theme, showCameras: false });
    drawShoppers(ctx, shoppers, { cell, theme, detections: false, flagged, time: 0 });
    ctx.restore();
    const px = e.x * cell - ox;
    const py = e.y * cell - oy;
    ctx.strokeStyle = ALERT_COLOR.warning;
    ctx.lineWidth = 3;
    ctx.strokeRect(px - 22, py - 24, 44, 50);
    ctx.fillStyle = "rgba(0,0,0,0.65)";
    ctx.fillRect(0, 160, 240, 20);
    ctx.fillStyle = "#fff";
    ctx.font = "600 11px ui-monospace, Menlo, monospace";
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillText(`${e.cameraName.toUpperCase()} · ${e.label}`, 6, 170);
    return snap;
  } catch {
    return null;
  }
}
