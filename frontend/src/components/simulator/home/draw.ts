import { CAMERAS, FURNITURE, PLAN_H, PLAN_W, ROOMS, ROOM_BY_ID, STAIR, STAIRWELL, wallSegments, type FloorId, type Rect } from "./house";
import type { Point, SimState } from "./sim";
import { darkQuery } from "@/lib/theme";

export interface Palette {
  bg: string;
  surface: string;
  fg: string;
  muted: string;
  subtle: string;
  border: string;
  accent: string;
  warning: string;
  danger: string;
  dark: boolean;
}

export function readPalette(el: Element): Palette {
  const cs = getComputedStyle(el);
  const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  return {
    bg: v("--bg", "#f2f2f7"),
    surface: v("--surface", "#fff"),
    fg: v("--fg", "#1d1d1f"),
    muted: v("--muted", "#515154"),
    subtle: v("--subtle", "#6e6e73"),
    border: v("--border-strong", "#999"),
    accent: v("--accent", "#0071e3"),
    warning: v("--warning", "#a34a00"),
    danger: v("--danger", "#d70015"),
    dark: darkQuery().matches,
  };
}

export interface DrawOptions {
  floor: FloorId;
  width: number; // CSS pixels
  height: number;
  dpr: number;
  palette: Palette;
  /** Show where items truly are (the simulator's god view). */
  showTruth: boolean;
  /** Pulse at Recall's last-known location for this point. */
  highlight?: (Point & { itemId: string }) | null;
  /** Zoom into a window around this point (for snapshots). */
  crop?: { x: number; y: number; half: number } | null;
  /** Animation time in ms, for the pulse. */
  now: number;
}

const PAD = 1;

/** Plan feet -> canvas transform. */
export function viewTransform(o: Pick<DrawOptions, "width" | "height" | "crop">) {
  const vx = o.crop ? o.crop.x - o.crop.half * (o.width / o.height) : -PAD;
  const vy = o.crop ? o.crop.y - o.crop.half : -PAD;
  const vw = o.crop ? o.crop.half * 2 * (o.width / o.height) : PLAN_W + PAD * 2;
  const vh = o.crop ? o.crop.half * 2 : PLAN_H + PAD * 2;
  const s = Math.min(o.width / vw, o.height / vh);
  const ox = (o.width - vw * s) / 2 - vx * s;
  const oy = (o.height - vh * s) / 2 - vy * s;
  return { s, ox, oy, toPlan: (px: number, py: number) => ({ x: (px - ox) / s, y: (py - oy) / s }) };
}

function rectPath(ctx: CanvasRenderingContext2D, r: Rect) {
  ctx.rect(r.x, r.y, r.w, r.h);
}

export function drawFloor(ctx: CanvasRenderingContext2D, sim: SimState, o: DrawOptions) {
  const { palette: c, floor } = o;
  if (!(o.width > 1 && o.height > 1)) return;
  const { s, ox, oy } = viewTransform(o);
  ctx.setTransform(o.dpr, 0, 0, o.dpr, 0, 0);
  ctx.clearRect(0, 0, o.width, o.height);
  ctx.fillStyle = c.surface;
  ctx.fillRect(0, 0, o.width, o.height);
  ctx.setTransform(o.dpr * s, 0, 0, o.dpr * s, o.dpr * ox, o.dpr * oy);
  const px = 1 / s; // one CSS pixel in feet
  // Phones: the plan is small, so give the text a little more size than the drawing.
  const fpx = px * (o.width < 560 ? 1.3 : 1);

  const rooms = ROOMS.filter((r) => r.floor === floor);
  const watched = new Set(CAMERAS.flatMap((cam) => cam.rooms));

  // Room floors
  for (const room of rooms) {
    ctx.beginPath();
    room.rects.forEach((r) => rectPath(ctx, r));
    ctx.fillStyle = room.outside ? (c.dark ? "#26262a" : "#e5e5ea") : c.dark ? "#2c2c2e" : "#fafafa";
    ctx.fill();
    if (!watched.has(room.id)) {
      // Hatch the rooms no camera can see.
      ctx.save();
      ctx.clip();
      ctx.strokeStyle = c.dark ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.05)";
      ctx.lineWidth = px;
      for (let d = -PLAN_H; d < PLAN_W + PLAN_H; d += 1) {
        ctx.beginPath();
        ctx.moveTo(d, 0);
        ctx.lineTo(d + PLAN_H, PLAN_H);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // Camera view cones, clipped to the rooms they can see.
  for (const cam of CAMERAS.filter((k) => k.floor === floor)) {
    ctx.save();
    ctx.beginPath();
    cam.rooms.forEach((id) => ROOM_BY_ID[id].rects.forEach((r) => rectPath(ctx, r)));
    ctx.clip();
    ctx.beginPath();
    ctx.moveTo(cam.x, cam.y);
    ctx.arc(cam.x, cam.y, cam.range, cam.dir - cam.fov / 2, cam.dir + cam.fov / 2);
    ctx.closePath();
    const g = ctx.createRadialGradient(cam.x, cam.y, 0, cam.x, cam.y, cam.range);
    g.addColorStop(0, withAlpha(c.accent, 0.22));
    g.addColorStop(1, withAlpha(c.accent, 0.03));
    ctx.fillStyle = g;
    ctx.fill();
    ctx.restore();
  }

  // Furniture
  for (const f of FURNITURE.filter((k) => k.floor === floor)) {
    const r = f.rect;
    ctx.beginPath();
    roundRect(ctx, r, f.kind === "bed" || f.kind === "sofa" || f.kind === "chair" ? 0.5 : 0.2);
    ctx.fillStyle = furnitureFill(f.kind, c.dark);
    ctx.fill();
    ctx.strokeStyle = withAlpha(c.fg, 0.25);
    ctx.lineWidth = px;
    ctx.stroke();
    if (f.kind === "bed") {
      ctx.fillStyle = c.dark ? "#55555a" : "#ffffff";
      const pillowH = Math.min(1.4, r.h * 0.2);
      ctx.fillRect(r.x + 0.3, r.y + 0.3, r.w - 0.6, pillowH);
    }
  }

  // Stairs: one straight flight climbing north from the front hall.
  {
    const x0 = STAIR.x;
    const x1 = STAIR.x + STAIR.w;
    ctx.lineWidth = px;
    if (floor === 1) {
      ctx.fillStyle = c.dark ? "#3a342c" : "#efe6d8";
      ctx.fillRect(x0, STAIR.top, STAIR.w, STAIR.foot - STAIR.top);
      ctx.strokeStyle = withAlpha(c.fg, 0.35);
      for (let i = 0; i < STAIR.risers; i++) {
        const y = STAIR.foot - i * STAIR.tread;
        ctx.beginPath();
        ctx.moveTo(x0, y);
        ctx.lineTo(x1, y);
        ctx.stroke();
      }
    } else {
      // The stairwell: open to the floor below, with a railing round it.
      ctx.fillStyle = c.dark ? "#1f1f22" : "#e9e9ee";
      ctx.fillRect(STAIRWELL.x, STAIRWELL.y, STAIRWELL.w, STAIRWELL.h);
      ctx.strokeStyle = withAlpha(c.fg, 0.18);
      ctx.setLineDash([3 * px, 3 * px]);
      for (let i = 1; i < STAIR.risers; i++) {
        const y = STAIR.top + i * STAIR.tread;
        if (y > STAIRWELL.y + STAIRWELL.h) break;
        ctx.beginPath();
        ctx.moveTo(x0, y);
        ctx.lineTo(x1, y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.strokeStyle = withAlpha(c.fg, 0.7);
      ctx.lineWidth = Math.max(0.15, 1.5 * px);
      ctx.beginPath();
      ctx.moveTo(x0, STAIRWELL.y);
      ctx.lineTo(x0, STAIRWELL.y + STAIRWELL.h);
      ctx.lineTo(x1, STAIRWELL.y + STAIRWELL.h);
      ctx.stroke();
    }
    // Direction arrow, pointing up the flight.
    const cx = STAIR.cx;
    const yA = floor === 1 ? STAIR.foot - 1 : STAIR.top + 6;
    const yB = floor === 1 ? STAIR.top + 2 : STAIR.top + 1;
    ctx.strokeStyle = c.subtle;
    ctx.fillStyle = c.subtle;
    ctx.lineWidth = Math.max(0.1, 1.2 * px);
    ctx.beginPath();
    ctx.moveTo(cx, yA);
    ctx.lineTo(cx, yB);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, yB - 0.6);
    ctx.lineTo(cx - 0.5, yB + 0.3);
    ctx.lineTo(cx + 0.5, yB + 0.3);
    ctx.closePath();
    ctx.fill();
    ctx.font = `600 ${10 * fpx}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.save();
    ctx.translate(cx, (yA + yB) / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = c.dark ? "#2c2c2e" : "#fafafa";
    const tag = floor === 1 ? "UP" : "DOWN";
    const tw = ctx.measureText(tag).width + 4 * fpx;
    ctx.fillRect(-tw / 2, -6 * fpx, tw, 12 * fpx);
    ctx.fillStyle = c.subtle;
    ctx.fillText(tag, 0, 0);
    ctx.restore();
  }

  // Walls: exterior thicker. Door gaps are already left out.
  ctx.strokeStyle = c.fg;
  ctx.lineCap = "square";
  for (const w of wallSegments(floor)) {
    ctx.lineWidth = w.exterior ? Math.max(0.5, 3.5 * px) : Math.max(0.3, 2 * px);
    ctx.beginPath();
    if (w.horizontal) {
      ctx.moveTo(w.a, w.at);
      ctx.lineTo(w.b, w.at);
    } else {
      ctx.moveTo(w.at, w.a);
      ctx.lineTo(w.at, w.b);
    }
    ctx.stroke();
  }
  ctx.lineCap = "butt";
  // Balustrade along the stair's open side.
  if (floor === 1) {
    ctx.strokeStyle = withAlpha(c.fg, 0.6);
    ctx.lineWidth = Math.max(0.12, 1.2 * px);
    ctx.beginPath();
    ctx.moveTo(STAIR.x, STAIR.top);
    ctx.lineTo(STAIR.x, STAIR.foot);
    ctx.stroke();
  }

  // Room labels
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (!o.crop) {
    for (const room of rooms) {
      if (room.id.startsWith("stairs")) continue;
      const r = room.rects[0];
      const cx = r.x + r.w / 2;
      const cy = room.id === "hall" ? r.y + r.h / 2 : room.id === "foyer" ? r.y + r.h / 2 + 1 : r.y + r.h - 1.4;
      ctx.fillStyle = c.muted;
      ctx.font = `600 ${11 * fpx}px system-ui, sans-serif`;
      ctx.fillText(room.name, cx, cy - (watched.has(room.id) ? 0 : 6 * fpx));
      if (!watched.has(room.id)) {
        ctx.fillStyle = c.subtle;
        ctx.font = `${9.5 * fpx}px system-ui, sans-serif`;
        ctx.fillText(o.width < 560 ? (room.privacy ? "private" : "no camera") : room.privacy ? "not watched · private" : "not watched", cx, cy + 7 * fpx);
      }
    }
  }

  // Cameras
  for (const cam of CAMERAS.filter((k) => k.floor === floor)) {
    ctx.save();
    ctx.translate(cam.x, cam.y);
    ctx.rotate(cam.dir);
    ctx.fillStyle = c.accent;
    ctx.beginPath();
    ctx.roundRect(-5 * px, -4 * px, 9 * px, 8 * px, Math.max(0, 2 * px));
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(4 * px, -2.5 * px);
    ctx.lineTo(8 * px, -4.5 * px);
    ctx.lineTo(8 * px, 4.5 * px);
    ctx.lineTo(4 * px, 2.5 * px);
    ctx.fill();
    ctx.restore();
  }

  // Items (true positions)
  if (o.showTruth) {
    for (const item of sim.items) {
      if (item.floor !== floor || item.carriedBy) continue;
      ctx.beginPath();
      ctx.arc(item.x, item.y, 3.2 * px, 0, Math.PI * 2);
      ctx.fillStyle = c.warning;
      ctx.fill();
      ctx.strokeStyle = c.surface;
      ctx.lineWidth = 1.2 * px;
      ctx.stroke();
    }
  }

  // Recall's last-known spot for the searched item
  const h = o.highlight;
  if (h && h.floor === floor) {
    const phase = (o.now % 1600) / 1600;
    for (const k of [0, 0.5]) {
      const p = (phase + k) % 1;
      ctx.beginPath();
      ctx.arc(h.x, h.y, (6 + p * 26) * px, 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha(c.danger, 1 - p);
      ctx.lineWidth = 2.5 * px;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(h.x, h.y, 5 * px, 0, Math.PI * 2);
    ctx.fillStyle = c.danger;
    ctx.fill();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 1.5 * px;
    ctx.stroke();
  }

  // People
  for (const p of sim.people) {
    if (p.floor !== floor) continue;
    const dog = p.def.kind === "dog";
    const rad = (dog ? 4.5 : p.def.kind === "child" ? 6 : 7) * px;
    ctx.globalAlpha = p.visible ? 1 : 0.55;
    ctx.beginPath();
    ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
    ctx.fillStyle = p.def.color;
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.font = `700 ${(dog ? 6 : 8) * fpx}px system-ui, sans-serif`;
    ctx.fillText(p.def.name[0], p.x, p.y + 0.5 * px);
    if (p.carrying.length) {
      ctx.beginPath();
      ctx.arc(p.x + rad, p.y - rad, 3 * px, 0, Math.PI * 2);
      ctx.fillStyle = c.warning;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    // Detection box, only when a camera actually sees them.
    if (p.visible) {
      const bw = rad * 2 + 8 * px;
      ctx.strokeStyle = p.def.color;
      ctx.lineWidth = 1.5 * px;
      ctx.strokeRect(p.x - bw / 2, p.y - bw / 2, bw, bw);
      const label = `${dog ? "dog" : "person"} · ${p.def.name}`;
      ctx.font = `600 ${9 * fpx}px system-ui, sans-serif`;
      const tw = ctx.measureText(label).width + 6 * px;
      const lh = 12 * fpx;
      ctx.fillStyle = p.def.color;
      ctx.fillRect(p.x - bw / 2, p.y - bw / 2 - lh, tw, lh);
      ctx.fillStyle = "#fff";
      ctx.textAlign = "left";
      ctx.fillText(label, p.x - bw / 2 + 3 * px, p.y - bw / 2 - lh / 2);
      ctx.textAlign = "center";
    }
  }
}

function roundRect(ctx: CanvasRenderingContext2D, r: Rect, rad: number) {
  ctx.roundRect(r.x, r.y, r.w, r.h, Math.max(0, Math.min(rad, Math.abs(r.w) / 2, Math.abs(r.h) / 2)));
}

function furnitureFill(kind: string, dark: boolean): string {
  const light: Record<string, string> = {
    counter: "#d9d4cc",
    table: "#c9a77c",
    sofa: "#9fb4c7",
    bed: "#c7d3e0",
    desk: "#c9a77c",
    chair: "#9fb4c7",
    appliance: "#e4e6ea",
    car: "#b8bcc4",
    tub: "#e8f1f8",
    toilet: "#eef2f5",
    shelf: "#b08f6a",
  };
  const darkMap: Record<string, string> = {
    counter: "#4a4741",
    table: "#6b5539",
    sofa: "#3f5163",
    bed: "#3d4757",
    desk: "#6b5539",
    chair: "#3f5163",
    appliance: "#48484d",
    car: "#3a3d44",
    tub: "#36444f",
    toilet: "#3c4246",
    shelf: "#5c4a36",
  };
  return (dark ? darkMap : light)[kind] ?? "#999";
}

export function withAlpha(color: string, a: number): string {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return color;
  let hex = m[1];
  if (hex.length === 3) hex = hex.split("").map((ch) => ch + ch).join("");
  const n = parseInt(hex, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
