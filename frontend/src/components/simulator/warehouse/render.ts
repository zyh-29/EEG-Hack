/**
 * Draws the warehouse top-down on a 2D canvas. Reads the sim, never changes it.
 */

import { bayLetter, DOCKS, FLOOR_H, FLOOR_W, FURNITURE, rackLabel, YARD_H, ZONES, type Camera } from "./catalog";
import { rackRect, seenByCamera, stockStatus, type Pt, type SimState } from "./sim";
import { darkQuery } from "@/lib/theme";

export interface Palette {
  bg: string;
  surface: string;
  fill: string;
  border: string;
  borderStrong: string;
  fg: string;
  muted: string;
  subtle: string;
  accent: string;
  success: string;
  warning: string;
  danger: string;
  dark: boolean;
}

/** Margin around the floor, in metres. */
export const PAD = 1;
export const WORLD_W = FLOOR_W + PAD * 2;
export const WORLD_H = FLOOR_H + YARD_H * 2 + PAD * 2;

export interface View {
  scale: number; // CSS px per metre
  width: number; // CSS px
  height: number;
}

export interface Overlay {
  mode: "run" | "draw";
  selectedSku: number | null;
  route: Pt[] | null;
  selection: { kind: "rack" | "camera"; id: string } | null;
  invalid: boolean;
  showCones: boolean;
  showHidden: boolean;
  /** Real seconds, for pulsing. */
  now: number;
}

export function readPalette(el: Element): Palette {
  const cs = getComputedStyle(el);
  const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  return {
    bg: v("--bg", "#f2f2f7"),
    surface: v("--surface", "#ffffff"),
    fill: v("--fill", "rgba(118,118,128,0.12)"),
    border: v("--border", "rgba(60,60,67,0.14)"),
    borderStrong: v("--border-strong", "rgba(60,60,67,0.3)"),
    fg: v("--fg", "#1d1d1f"),
    muted: v("--muted", "#515154"),
    subtle: v("--subtle", "#6e6e73"),
    accent: v("--accent", "#0071e3"),
    success: v("--success", "#1f7a35"),
    warning: v("--warning", "#a34a00"),
    danger: v("--danger", "#d70015"),
    dark: typeof window !== "undefined" && darkQuery().matches,
  };
}

/** World metres to canvas CSS px. */
export const toPx = (view: View, m: number) => (m + PAD) * view.scale;

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2)));
}

export function drawScene(ctx: CanvasRenderingContext2D, s: SimState, view: View, pal: Palette, ov: Overlay) {
  const k = view.scale;
  const X = (m: number) => toPx(view, m);
  const font = (px: number, weight = 500) => `${weight} ${Math.round(px)}px -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;
  const small = Math.max(9, Math.min(12, k * 0.62));

  ctx.clearRect(0, 0, view.width, view.height);
  // Everything below is in floor coordinates; the receiving yard sits above y = 0.
  ctx.save();
  ctx.translate(0, YARD_H * k);

  // Truck yards
  ctx.fillStyle = pal.fill;
  ctx.fillRect(X(0), X(-YARD_H), FLOOR_W * k, YARD_H * k);
  ctx.fillRect(X(0), X(FLOOR_H), FLOOR_W * k, YARD_H * k);

  // Floor
  ctx.fillStyle = pal.surface;
  ctx.fillRect(X(0), X(0), FLOOR_W * k, FLOOR_H * k);

  // Grid
  ctx.lineWidth = 1;
  ctx.strokeStyle = pal.border;
  ctx.globalAlpha = ov.mode === "draw" ? 0.9 : 0.35;
  ctx.beginPath();
  const stepM = ov.mode === "draw" ? 1 : 5;
  for (let x = stepM; x < FLOOR_W; x += stepM) {
    ctx.moveTo(Math.round(X(x)) + 0.5, X(0));
    ctx.lineTo(Math.round(X(x)) + 0.5, X(FLOOR_H));
  }
  for (let y = stepM; y < FLOOR_H; y += stepM) {
    ctx.moveTo(X(0), Math.round(X(y)) + 0.5);
    ctx.lineTo(X(FLOOR_W), Math.round(X(y)) + 0.5);
  }
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Painted zones
  for (const z of ZONES) {
    if (z.kind !== "label") {
      ctx.globalAlpha = 0.07;
      ctx.fillStyle = z.kind === "in" ? pal.success : z.kind === "out" ? pal.accent : pal.fg;
      roundRect(ctx, X(z.x), X(z.y), z.w * k, z.h * k, k * 0.3);
      ctx.fill();
      ctx.globalAlpha = 0.5;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = pal.subtle;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = pal.subtle;
    ctx.font = font(small, 600);
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const label = z.label.toUpperCase();
    if (ctx.measureText(label).width < z.w * k - 8) ctx.fillText(label, X(z.x) + 4, X(z.y) + 3);
  }

  // Pack tables, conveyors, chargers and pallets: what people walk around
  ctx.fillStyle = pal.fill;
  ctx.strokeStyle = pal.borderStrong;
  ctx.lineWidth = 1;
  for (const f of FURNITURE) {
    roundRect(ctx, X(f.x), X(f.y), f.w * k, f.h * k, k * 0.1);
    ctx.fill();
    ctx.stroke();
  }

  // Walls, with gaps for the dock doors (receiving on top, shipping at the bottom)
  ctx.strokeStyle = pal.borderStrong;
  ctx.lineWidth = Math.max(2, k * 0.25);
  ctx.beginPath();
  ctx.moveTo(X(0), X(0));
  ctx.lineTo(X(0), X(FLOOR_H));
  for (const d of DOCKS.filter((d) => d.kind === "out").sort((a, b) => a.x - b.x)) {
    ctx.lineTo(X(d.x), X(FLOOR_H));
    ctx.moveTo(X(d.x + d.width), X(FLOOR_H));
  }
  ctx.lineTo(X(FLOOR_W), X(FLOOR_H));
  ctx.lineTo(X(FLOOR_W), X(0));
  for (const d of DOCKS.filter((d) => d.kind === "in").sort((a, b) => b.x - a.x)) {
    ctx.lineTo(X(d.x + d.width), X(0));
    ctx.moveTo(X(d.x), X(0));
  }
  ctx.lineTo(X(0), X(0));
  ctx.stroke();

  // Docks and trucks
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  DOCKS.forEach((d, i) => {
    const inbound = d.kind === "in";
    const wallY = inbound ? 0 : FLOOR_H;
    const out = inbound ? -1 : 1; // direction away from the building
    const color = inbound ? pal.success : pal.accent;
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.85;
    ctx.fillRect(X(d.x), X(wallY) - 2, d.width * k, 4);
    ctx.globalAlpha = 1;
    const truck = inbound ? s.trucks.find((t) => t.dock === i && (t.status === "docked" || t.status === "leaving")) : null;
    if (!inbound || truck) {
      const tw = (d.width - 0.8) * k;
      const th = (YARD_H - 0.6) * k;
      const tx = X(d.x + 0.4);
      const ty = inbound ? X(-YARD_H + 0.3) : X(FLOOR_H + 0.3);
      ctx.fillStyle = pal.surface;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.globalAlpha = truck?.status === "leaving" ? 0.45 : 1;
      roundRect(ctx, tx, ty, tw, th, k * 0.2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.font = font(small, 600);
      const text = truck ? truck.id : "Trailer";
      if (ctx.measureText(text).width < tw - 4) ctx.fillText(text, tx + tw / 2, X(wallY + out * YARD_H * 0.66));
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = color;
    ctx.font = font(small, 700);
    ctx.fillText(d.label, X(d.x + d.width / 2), X(wallY + out * 1.1));
  });

  // Camera views
  if (ov.showCones) {
    for (const c of s.layout.cameras) {
      const poly = s.geo.cones.get(c.id);
      if (!poly) continue;
      const selected = ov.selection?.kind === "camera" && ov.selection.id === c.id;
      ctx.beginPath();
      ctx.moveTo(X(poly[0]), X(poly[1]));
      for (let i = 2; i < poly.length; i += 2) ctx.lineTo(X(poly[i]), X(poly[i + 1]));
      ctx.closePath();
      ctx.fillStyle = pal.accent;
      ctx.globalAlpha = selected ? 0.2 : pal.dark ? 0.13 : 0.09;
      ctx.fill();
      ctx.globalAlpha = selected ? 0.7 : 0.3;
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  // Racks: each bay coloured by its worst bin
  const worst = new Map<number, "ok" | "low" | "out">();
  let selectedBay = -1;
  for (const st of s.stock) {
    if (!st.bin) continue;
    const b = s.geo.bayOfBin.get(st.bin);
    if (b === undefined) continue;
    if (st.sku === ov.selectedSku) selectedBay = b;
    const status = stockStatus(st);
    const prev = worst.get(b);
    if (!prev || status === "out" || (status === "low" && prev === "ok")) worst.set(b, status);
  }
  s.geo.bays.forEach((bay, i) => {
    const x = X(bay.x);
    const y = X(bay.y);
    const w = bay.w * k;
    const h = bay.h * k;
    const status = worst.get(i);
    ctx.fillStyle = pal.fill;
    ctx.fillRect(x, y, w, h);
    if (status === "low" || status === "out") {
      ctx.fillStyle = status === "out" ? pal.danger : pal.warning;
      ctx.globalAlpha = status === "out" ? 0.75 : 0.55;
      ctx.fillRect(x, y, w, h);
      ctx.globalAlpha = 1;
    } else if (status === "ok") {
      ctx.fillStyle = pal.success;
      ctx.globalAlpha = 0.28;
      ctx.fillRect(x, y, w, h);
      ctx.globalAlpha = 1;
    }
    if (ov.showCones && bay.seenBy == null) {
      // Out of every camera's view: hatched.
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      ctx.strokeStyle = pal.subtle;
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let d = -h; d < w + h; d += 5) {
        ctx.moveTo(x + d, y + h);
        ctx.lineTo(x + d + h, y);
      }
      ctx.stroke();
      ctx.restore();
    }
    ctx.strokeStyle = pal.borderStrong;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  });
  s.layout.racks.forEach((r) => {
    const rr = rackRect(r);
    // Pallet racks get a heavy frame, pick shelving a light one.
    ctx.strokeStyle = r.zone === "R" ? pal.fg : pal.muted;
    ctx.lineWidth = r.zone === "R" ? 2 : 1;
    ctx.strokeRect(X(rr.x), X(rr.y), rr.w * k, rr.h * k);
    ctx.fillStyle = pal.fg;
    ctx.font = font(Math.max(9, Math.min(12, k * 0.6)), 700);
    ctx.textBaseline = "middle";
    if (r.dir === "h") {
      ctx.textAlign = "right";
      ctx.fillText(rackLabel(r), X(rr.x) - 3, X(rr.y + 0.5));
    } else {
      ctx.textAlign = "center";
      // Back-to-back shelving: put the second unit's label underneath so they don't collide.
      const twin = s.layout.racks.some((o) => o.dir === "v" && o.x === r.x - 1 && o.y < rr.y + rr.h && o.y + o.bays * 2 > rr.y);
      ctx.fillText(rackLabel(r), X(rr.x + 0.5), twin ? X(rr.y + rr.h + 0.6) : X(rr.y - 0.6));
    }
    const selected = ov.selection?.kind === "rack" && ov.selection.id === r.id;
    if (selected) {
      ctx.strokeStyle = ov.invalid ? pal.danger : pal.accent;
      ctx.lineWidth = 2.5;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(X(rr.x) - 3, X(rr.y) - 3, rr.w * k + 6, rr.h * k + 6);
      ctx.setLineDash([]);
    }
  });
  if (k >= 15 && ov.mode === "run") {
    ctx.fillStyle = pal.subtle;
    ctx.font = font(Math.min(10, k * 0.5), 500);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const bay of s.geo.bays) ctx.fillText(bayLetter(bay.bay), X(bay.x + bay.w / 2), X(bay.y + bay.h / 2));
  }

  // Locate: route and highlighted bay
  if (ov.route && ov.route.length > 1) {
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.setLineDash([8, 6]);
    ctx.lineDashOffset = -ov.now * 20;
    ctx.beginPath();
    ctx.moveTo(X(ov.route[0].x), X(ov.route[0].y));
    for (const p of ov.route.slice(1)) ctx.lineTo(X(p.x), X(p.y));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
    const o = ov.route[0];
    ctx.fillStyle = pal.accent;
    ctx.beginPath();
    ctx.arc(X(o.x), X(o.y), Math.max(4, k * 0.3), 0, Math.PI * 2);
    ctx.fill();
  }
  if (selectedBay >= 0) {
    const bay = s.geo.bays[selectedBay];
    const pulse = 0.5 + 0.5 * Math.sin(ov.now * 4);
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 3;
    ctx.strokeRect(X(bay.x) - 2, X(bay.y) - 2, bay.w * k + 4, bay.h * k + 4);
    ctx.globalAlpha = 0.25 + 0.35 * (1 - pulse);
    ctx.lineWidth = 2;
    const g = 4 + pulse * k * 0.8;
    ctx.strokeRect(X(bay.x) - g, X(bay.y) - g, bay.w * k + g * 2, bay.h * k + g * 2);
    ctx.globalAlpha = 1;
  }

  // People and forklifts. Boxed and labelled only where a camera can see them.
  for (const a of s.agents) {
    const cam = seenByCamera(s.layout, s.geo, a.x, a.y);
    if (cam == null && !ov.showHidden) continue;
    ctx.globalAlpha = cam == null ? 0.3 : 1;
    const x = X(a.x);
    const y = X(a.y);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a.heading);
    if (a.kind === "forklift") {
      const L = 1.3 * k;
      const Wd = 0.85 * k;
      ctx.fillStyle = pal.warning;
      roundRect(ctx, -L / 2, -Wd / 2, L * 0.75, Wd, k * 0.15);
      ctx.fill();
      ctx.strokeStyle = pal.fg;
      ctx.lineWidth = Math.max(1.5, k * 0.1);
      ctx.beginPath();
      ctx.moveTo(L * 0.25, -Wd * 0.3);
      ctx.lineTo(L * 0.55, -Wd * 0.3);
      ctx.moveTo(L * 0.25, Wd * 0.3);
      ctx.lineTo(L * 0.55, Wd * 0.3);
      ctx.stroke();
      if (a.carrying > 0) {
        ctx.fillStyle = pal.muted;
        ctx.fillRect(L * 0.27, -Wd * 0.42, L * 0.3, Wd * 0.84);
      }
    } else {
      ctx.fillStyle = pal.fg;
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(3, 0.32 * k), 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = pal.surface;
      ctx.beginPath();
      ctx.arc(0.14 * k, 0, Math.max(1, 0.1 * k), 0, Math.PI * 2);
      ctx.fill();
      if (a.carrying > 0) {
        ctx.fillStyle = pal.warning;
        ctx.fillRect(0.3 * k, -0.22 * k, 0.32 * k, 0.44 * k);
      }
    }
    ctx.restore();
    if (cam != null) {
      const half = (a.kind === "forklift" ? 0.95 : 0.55) * k;
      ctx.strokeStyle = pal.success;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x - half, y - half, half * 2, half * 2);
      const label = `${a.kind} #${a.id}`;
      ctx.font = font(small, 600);
      const tw = ctx.measureText(label).width + 8;
      const th = small + 5;
      ctx.fillStyle = pal.success;
      ctx.fillRect(x - half, y - half - th, tw, th);
      ctx.fillStyle = pal.dark ? "#000" : "#fff";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(label, x - half + 4, y - half - th / 2);
    }
    ctx.globalAlpha = 1;
  }

  // Cameras
  for (const c of s.layout.cameras) drawCamera(ctx, view, pal, c, ov);
  ctx.restore();
}

function drawCamera(ctx: CanvasRenderingContext2D, view: View, pal: Palette, c: Camera, ov: Overlay) {
  const k = view.scale;
  const x = toPx(view, c.x + 0.5);
  const y = toPx(view, c.y + 0.5);
  const r = Math.max(6, k * 0.45);
  const selected = ov.selection?.kind === "camera" && ov.selection.id === c.id;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((c.angle * Math.PI) / 180);
  ctx.fillStyle = pal.accent;
  roundRect(ctx, -r * 0.7, -r * 0.55, r * 1.5, r * 1.1, r * 0.25);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(r * 0.75, -r * 0.2);
  ctx.lineTo(r * 1.25, -r * 0.5);
  ctx.lineTo(r * 1.25, r * 0.5);
  ctx.lineTo(r * 0.75, r * 0.2);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = pal.dark ? "#000" : "#fff";
  ctx.font = `700 ${Math.round(Math.max(8, r * 0.95))}px -apple-system, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(c.n), x, y + 0.5);
  if (selected) {
    ctx.strokeStyle = ov.invalid ? pal.danger : pal.accent;
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.arc(x, y, r * 1.8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    if (ov.mode === "draw") {
      const h = cameraHandle(c);
      const hx = toPx(view, h.x);
      const hy = toPx(view, h.y);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(hx, hy);
      ctx.stroke();
      ctx.fillStyle = pal.surface;
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(hx, hy, Math.max(7, k * 0.45), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
}

/** Where the "turn the camera" handle sits, in world metres. */
export function cameraHandle(c: Camera): Pt {
  const a = (c.angle * Math.PI) / 180;
  return { x: c.x + 0.5 + Math.cos(a) * 3, y: c.y + 0.5 + Math.sin(a) * 3 };
}
