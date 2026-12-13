import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { SpaceObject } from "@/types";

/**
 * Models for everything the space can contain. Each is built in meters at the
 * measured size (w, h, d), standing on y = 0 with its front toward +z, so edges
 * and handles keep their true proportions. Colors come from the camera.
 */

type Tone = "body" | "shade" | "dark" | "metal" | "light" | "glass" | "screen" | "soft" | "leaf" | "earth";
type Part = [geometry: THREE.BufferGeometry, x: number, y: number, z: number, tone?: Tone];
type Builder = (w: number, h: number, d: number) => Part[];

const V = (x: number, y: number) => new THREE.Vector2(x, y);
const rbox = (w: number, h: number, d: number, r = 0.2) =>
  new RoundedBoxGeometry(w, h, d, 3, Math.min(w, h, d) * Math.min(r, 0.49));
const cyl = (top: number, bottom: number, h: number, sides = 40) => new THREE.CylinderGeometry(top, bottom, h, sides);
const ball = (r: number) => new THREE.SphereGeometry(r, 32, 20);
const lathe = (points: [number, number][], sides = 48) => new THREE.LatheGeometry(points.map(([x, y]) => V(x, y)), sides);
const tube = (points: [number, number, number][], r: number, closed = false) =>
  new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), closed), 40, r, 12, closed);

/** A slab with rounded corners seen from above (phones, books, tabletops). */
function plate(w: number, h: number, d: number, corner: number): THREE.BufferGeometry {
  const r = Math.min(corner, w / 2 - 1e-4, d / 2 - 1e-4);
  const s = new THREE.Shape();
  const [x, y] = [w / 2, d / 2];
  s.moveTo(-x + r, -y).lineTo(x - r, -y).absarc(x - r, -y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x, y - r).absarc(x - r, y - r, r, 0, Math.PI / 2, false);
  s.lineTo(-x + r, y).absarc(-x + r, y - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(-x, -y + r).absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5, false);
  const bevel = Math.min(h * 0.22, 0.004);
  const g = new THREE.ExtrudeGeometry(s, {
    depth: Math.max(h - 2 * bevel, 1e-4), bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 3, curveSegments: 8,
  });
  return g.rotateX(-Math.PI / 2).translate(0, bevel - h / 2, 0);
}

function legs(w: number, d: number, h: number, t: number, inset = 0.04, taper = 0.7): Part[] {
  return [-1, 1].flatMap((i) =>
    [-1, 1].map((j): Part => [cyl(t / 2, (t / 2) * taper, h, 20), i * (w / 2 - t / 2 - inset), h / 2, j * (d / 2 - t / 2 - inset), "dark"]),
  );
}

/** Rows of separate keys on a w x d field. */
function keys(w: number, d: number, rows: number, cols: number, h: number): THREE.BufferGeometry {
  const [a, b] = [w / cols, d / rows];
  const all: THREE.BufferGeometry[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const space = r === rows - 1 && c > cols * 0.28 && c < cols * 0.62;
      if (space && c !== Math.ceil(cols * 0.28)) continue;
      const span = space ? Math.ceil(cols * 0.62) - Math.ceil(cols * 0.28) : 1;
      all.push(new THREE.BoxGeometry(a * span * (span > 1 ? 0.97 : 0.84), h, b * 0.82).translate(-w / 2 + a * (c + span / 2), 0, -d / 2 + b * (r + 0.5)));
    }
  }
  return mergeGeometries(all);
}

// The screen stands at least 1 mm proud of the body: any less and the two flicker from across a room.
const handset: Builder = (w, h, d) => [
  [plate(w, h, d, Math.min(w, d) * 0.14), 0, h / 2, 0],
  [plate(w * 0.94, h * 0.12, d * 0.965, Math.min(w, d) * 0.12), 0, Math.max(h * 0.97, h * 0.94 + 0.001), 0, "screen"],
];

const printed: Builder = (w, h, d) => {
  const cover = Math.min(h * 0.14, 0.003);
  return [
    [plate(w, cover, d, 0.003), 0, cover / 2, 0],
    [new THREE.BoxGeometry(w * 0.955, Math.max(h - 2 * cover, 1e-3), d * 0.965), w * 0.012, h / 2, 0, "light"],
    [plate(w, cover, d, 0.003), 0, h - cover / 2, 0],
    [rbox(cover * 1.6, h, d, 0.45), -w / 2 + cover * 0.8, h / 2, 0],
  ];
};

const drawers: Builder = (w, h, d) => {
  const n = Math.max(2, Math.min(4, Math.round(h / 0.28)));
  const each = (h - 0.05) / n;
  return [
    [rbox(w, h - 0.02, d - 0.02, 0.03), 0, h / 2 + 0.01, -0.01],
    ...Array.from({ length: n }, (_, i): Part[] => {
      const y = 0.035 + each * (i + 0.5);
      return [
        [rbox(w - 0.03, each - 0.012, 0.018, 0.3), 0, y, d / 2 - 0.012, "shade"],
        [rbox(Math.min(w * 0.35, 0.16), 0.01, 0.018, 0.45), 0, y + each * 0.28, d / 2 + 0.006, "metal"],
      ];
    }).flat(),
  ];
};

const MODELS: Record<string, Builder> = {
  laptop: (w, h, d) => {
    const t = 0.016;
    const lean = 0.3; // radians past upright
    const lid = Math.min(d, (h - t) / Math.cos(lean));
    const place = (g: THREE.BufferGeometry, up: number, out: number) =>
      g.rotateX(Math.PI / 2).translate(0, up, out).rotateX(-lean);
    return [
      [plate(w, t, d, 0.012), 0, t / 2, 0],
      [keys(w * 0.86, d * 0.44, 5, 14, 0.0016), 0, t + 0.0006, -d * 0.13, "dark"],
      [plate(w * 0.34, 0.0008, d * 0.27, 0.006), 0, t + 0.0003, d * 0.28, "shade"],
      [cyl(0.005, 0.005, w * 0.8, 16).rotateZ(Math.PI / 2), 0, t, -d / 2 + 0.006, "dark"],
      [place(plate(w, 0.006, lid, 0.012), lid / 2, 0), 0, t, -d / 2 + 0.004],
      [place(plate(w * 0.965, 0.001, lid * 0.93, 0.006), lid / 2, 0.0035), 0, t, -d / 2 + 0.004, "screen"],
    ];
  },
  monitor: (w, h, d) => {
    const panel = Math.min(h * 0.78, w * 0.62);
    return [
      [rbox(w, panel, 0.022, 0.45), 0, h - panel / 2, 0, "dark"],
      [rbox(w * 0.5, panel * 0.55, 0.03, 0.45), 0, h - panel / 2, -0.02, "dark"],
      [new THREE.PlaneGeometry(w - 0.016, panel - 0.018), 0, h - panel / 2 + 0.002, 0.0118, "screen"],
      [rbox(0.045, h - panel / 2, 0.018, 0.4), 0, (h - panel / 2) / 2, -0.04, "metal"],
      [plate(Math.min(w * 0.42, 0.26), 0.01, Math.max(d, 0.16), 0.02), 0, 0.005, -0.02, "metal"],
    ];
  },
  keyboard: (w, h, d) => [
    [plate(w, h * 0.62, d, 0.01), 0, h * 0.31, 0],
    [keys(w * 0.96, d * 0.88, 5, w / d > 2.7 ? 18 : 15, h * 0.34), 0, h * 0.72, 0, "shade"],
  ],
  "computer mouse": (w, h, d) => [
    [new THREE.SphereGeometry(0.5, 40, 20, 0, Math.PI * 2, 0, Math.PI / 2).scale(w, h * 2, d), 0, 0, 0],
    [rbox(w * 0.1, h * 0.25, d * 0.17, 0.45), 0, h * 0.86, -d * 0.22, "dark"],
  ],
  phone: handset,
  tablet: handset,
  watch: (w, h, d) => [
    [plate(w * 0.5, h * 0.3, d, 0.006), 0, h * 0.15, 0, "shade"],
    [plate(w, h * 0.75, d * 0.52, 0.01), 0, h * 0.5, 0],
    [plate(w * 0.88, h * 0.1, d * 0.45, 0.008), 0, h * 0.9, 0, "screen"],
  ],
  "remote control": (w, h, d) => [
    [plate(w, h, d, w * 0.3), 0, h / 2, 0],
    [keys(w * 0.7, d * 0.62, 7, 3, h * 0.16), 0, h * 1.02, d * 0.08, "shade"],
    [cyl(w * 0.27, w * 0.27, h * 0.1), 0, h, -d * 0.34, "shade"],
  ],
  book: printed,
  notebook: printed,
  passport: printed,
  wallet: (w, h, d) => [
    [plate(w, h * 0.48, d, 0.008), 0, h * 0.24, 0],
    [plate(w, h * 0.48, d, 0.008), 0, h * 0.76, 0],
    [rbox(w, h * 0.9, 0.006, 0.45), 0, h / 2, -d / 2 + 0.003, "shade"],
  ],
  "id card": (w, h, d) => [[plate(w, h, d, 0.004), 0, h / 2, 0]],
  airpods: (w, h, d) => [
    [rbox(w, h * 0.64, d, 0.48), 0, h * 0.32, 0],
    [rbox(w, h * 0.38, d, 0.48), 0, h * 0.8, 0],
  ],
  glasses: (w, h, d) => {
    const r = Math.min(w * 0.22, h * 0.6);
    return [
      ...[-1, 1].flatMap((i): Part[] => [
        [new THREE.TorusGeometry(r, 0.0022, 10, 40), i * w * 0.25, r, d / 2, "dark"],
        [new THREE.CircleGeometry(r, 32), i * w * 0.25, r, d / 2, "glass"],
        [tube([[i * w * 0.48, r * 1.2, d / 2], [i * w * 0.49, r * 1.2, -d * 0.3], [i * w * 0.48, r * 0.5, -d / 2]], 0.002), 0, 0, 0, "dark"],
      ]),
      [tube([[-w * 0.04, r * 1.1, d / 2], [0, r * 1.35, d / 2], [w * 0.04, r * 1.1, d / 2]], 0.002), 0, 0, 0, "dark"],
    ];
  },
  keys: (w, h, d) => [
    [new THREE.TorusGeometry(d * 0.2, 0.0012, 8, 36).rotateX(Math.PI / 2), -w * 0.22, 0.002, -d * 0.2, "metal"],
    ...[-0.5, 0.15, 0.7].flatMap((turn): Part[] => {
      const at = (g: THREE.BufferGeometry, along: number) => g.translate(along, 0, 0).rotateY(-turn);
      return [
        [at(cyl(d * 0.17, d * 0.17, h * 0.2, 28), w * 0.2), -w * 0.22, h * 0.2 + turn * 0.002, -d * 0.1, "metal"],
        [at(rbox(w * 0.55, h * 0.16, d * 0.11, 0.2), w * 0.5), -w * 0.22, h * 0.2 + turn * 0.002, -d * 0.1, "metal"],
      ];
    }),
  ],
  mug: (w, h, d) => {
    const r = Math.min(d / 2, w * 0.39);
    const wall = r * 0.1;
    const handle = w - 2 * r;
    return [
      [lathe([[0, 0], [r * 0.84, 0], [r * 0.93, h * 0.03], [r, h * 0.12], [r, h * 0.985], [r - wall * 0.5, h], [r - wall, h * 0.985], [r - wall, h * 0.1], [0, h * 0.07]]), -handle / 2, 0, 0],
      [cyl(r - wall, r - wall, 0.001), -handle / 2, h * 0.78, 0, "earth"],
      [tube([[r * 0.95, h * 0.8, 0], [r + handle * 0.75, h * 0.76, 0], [r + handle, h * 0.5, 0], [r + handle * 0.7, h * 0.24, 0], [r * 0.95, h * 0.22, 0]], wall * 0.95), -handle / 2, 0, 0],
    ];
  },
  "water bottle": (w, h) => {
    const r = w / 2;
    return [
      [lathe([[0, 0], [r * 0.88, 0], [r, h * 0.03], [r, h * 0.66], [r * 0.9, h * 0.75], [r * 0.5, h * 0.83], [r * 0.46, h * 0.88], [0, h * 0.88]]), 0, 0, 0],
      [cyl(r * 0.52, r * 0.52, h * 0.12), 0, h * 0.94, 0, "dark"],
    ];
  },
  "soda can": (w, h) => {
    const r = w / 2;
    return [
      [lathe([[r * 0.8, 0], [r * 0.82, h * 0.01], [r, h * 0.07], [r, h * 0.9], [r * 0.82, h * 0.975]]), 0, 0, 0],
      [lathe([[0, 0.96 * h], [r * 0.74, 0.96 * h], [r * 0.78, 0.99 * h], [r * 0.83, 0.985 * h], [r * 0.82, 0.97 * h]]), 0, 0, 0, "metal"],
      [rbox(r * 0.3, h * 0.008, r * 0.6, 0.4), 0, h * 0.968, 0, "metal"],
    ];
  },
  chair: (w, h, d) => {
    const seat = Math.min(h * 0.52, 0.48);
    return [
      [rbox(w * 0.92, 0.055, d * 0.9, 0.48), 0, seat, 0.01],
      [new RoundedBoxGeometry(w * 0.88, h - seat - 0.1, 0.045, 4, 0.02).rotateX(-0.12), 0, (h + seat) / 2 + 0.04, -d * 0.43],
      ...[-1, 1].map((i): Part => [cyl(0.012, 0.012, h - seat - 0.05, 14).rotateX(-0.12), i * w * 0.3, (h + seat) / 2 - 0.03, -d * 0.45, "dark"]),
      ...legs(w * 0.9, d * 0.88, seat - 0.02, 0.034, 0.01, 0.6),
    ];
  },
  // A plain block under things on a surface that wasn't recognized.
  stand: (w, h, d) => [
    [plate(w, 0.02, d, 0.02), 0, h - 0.01, 0],
    [new THREE.BoxGeometry(w - 0.04, Math.max(h - 0.02, 0.01), d - 0.04), 0, Math.max(h - 0.02, 0.01) / 2, 0, "shade"],
  ],
  table: (w, h, d) => [
    [plate(w, 0.03, d, 0.02), 0, h - 0.015, 0],
    [new THREE.BoxGeometry(w - 0.12, 0.05, d - 0.12), 0, h - 0.055, 0, "shade"],
    ...legs(w, d, h - 0.03, 0.05, 0.02, 0.75),
  ],
  couch: (w, h, d) => {
    const seats = Math.max(1, Math.round((w - 0.3) / 0.7));
    const arm = Math.min(0.16, w * 0.12);
    const each = (w - 2 * arm) / seats;
    const base = h * 0.3;
    return [
      [rbox(w, base, d * 0.96, 0.15), 0, base / 2 + 0.05, 0, "shade"],
      [rbox(w, h * 0.8, d * 0.24, 0.35), 0, h * 0.6, -d * 0.38],
      ...[-1, 1].map((i): Part => [rbox(arm, h * 0.58, d * 0.94, 0.4), i * (w / 2 - arm / 2), h * 0.36, 0.01]),
      ...Array.from({ length: seats }, (_, i): Part[] => {
        const x = -w / 2 + arm + each * (i + 0.5);
        return [
          [rbox(each * 0.97, h * 0.2, d * 0.7, 0.4), x, base + h * 0.12, d * 0.1],
          [new RoundedBoxGeometry(each * 0.94, h * 0.42, d * 0.16, 4, d * 0.07).rotateX(-0.16), x, h * 0.7, -d * 0.2],
        ];
      }).flat(),
      ...legs(w, d, 0.06, 0.04, 0.05),
    ];
  },
  bed: (w, h, d) => {
    const along = w > d; // the pillows are at the end of the long side
    const [a, b] = along ? [d, w] : [w, d];
    const frame = h * 0.5;
    const turn = (g: THREE.BufferGeometry, x: number, y: number, z: number, tone?: Tone): Part =>
      along ? [g.rotateY(Math.PI / 2), z, y, -x, tone] : [g, x, y, z, tone];
    const pillows = a > 1.25 ? [-a * 0.24, a * 0.24] : [0];
    return [
      turn(rbox(a, 0.09, b, 0.2), 0, frame - 0.045, 0, "dark"),
      ...[-1, 1].flatMap((i) => [-1, 1].map((j): Part => turn(cyl(0.025, 0.02, frame - 0.08, 18), i * (a / 2 - 0.05), (frame - 0.08) / 2, j * (b / 2 - 0.05), "dark"))),
      turn(rbox(a * 0.98, h - frame, b * 0.98, 0.32), 0, (h + frame) / 2, 0, "soft"),
      turn(rbox(a, (h - frame) * 0.75, b * 0.66, 0.35), 0, h - (h - frame) * 0.3, b * 0.165),
      ...pillows.map((x) => turn(rbox(Math.min(0.62, a * 0.8), 0.11, 0.36, 0.49), x, h + 0.03, -b / 2 + 0.24, "soft")),
    ];
  },
  cabinet: drawers,
  bookshelf: (w, h, d) => {
    const n = Math.max(2, Math.round(h / 0.36));
    const gap = (h - 0.03) / n;
    const books: Part[] = [];
    for (let i = 0; i < n; i++) {
      let x = -w / 2 + 0.035;
      for (let k = 0; x < w / 2 - 0.09 && k < 40; k++) {
        const r = Math.abs(Math.sin(i * 12.9 + k * 78.2) * 43758.5) % 1; // the same books every time
        const t = 0.016 + r * 0.024;
        const tall = gap * (0.55 + 0.3 * ((r * 7) % 1));
        if ((k + i * 3) % 9 !== 8) books.push([rbox(t * 0.92, tall, d * 0.7, 0.12), x + t / 2, 0.03 + gap * i + tall / 2, 0.01, (["shade", "soft", "dark", "light"] as const)[Math.floor(r * 4)]]);
        x += t;
      }
    }
    return [
      ...[-1, 1].map((i): Part => [rbox(0.022, h, d, 0.2), i * (w / 2 - 0.011), h / 2, 0]),
      ...Array.from({ length: n + 1 }, (_, i): Part => [rbox(w - 0.04, 0.02, d, 0.2), 0, 0.015 + gap * i, 0]),
      [new THREE.BoxGeometry(w - 0.02, h - 0.01, 0.008), 0, h / 2, -d / 2 + 0.006, "shade"],
      ...books,
    ];
  },
  "potted plant": (w, h, d) => {
    const r = Math.min(w, d) * 0.3;
    const pot = h * 0.32;
    const leaves: Part[] = Array.from({ length: 22 }, (_, i): Part => {
      const turn = i * 2.39996;
      const up = 0.25 + 0.75 * ((i * 0.7548) % 1);
      const long = h * 0.3 * (0.75 + 0.5 * ((i * 0.37) % 1));
      const leaf = new THREE.SphereGeometry(0.5, 14, 10).scale(long * 0.34, long * 0.05, long).translate(0, 0, long * 0.48);
      return [leaf.rotateX(-1.25 * up + 0.2).rotateY(turn), Math.sin(turn) * r * 0.25, pot + h * 0.28 * up, Math.cos(turn) * r * 0.25, "leaf"];
    });
    return [
      [lathe([[0, 0], [r * 0.72, 0], [r * 0.98, pot * 0.86], [r * 1.08, pot * 0.87], [r * 1.08, pot], [r * 0.94, pot], [r * 0.9, pot * 0.85], [0, pot * 0.85]]), 0, 0, 0],
      [cyl(r * 0.92, r * 0.92, 0.01), 0, pot * 0.88, 0, "earth"],
      [cyl(0.008, 0.012, h * 0.4, 12), 0, pot + h * 0.18, 0, "leaf"],
      ...leaves,
    ];
  },
  "trash can": (w, h, d) => {
    const r = Math.min(w, d) / 2;
    return [
      [lathe([[0, 0], [r * 0.76, 0], [r * 0.8, h * 0.02], [r * 0.97, h * 0.97], [r, h * 0.98], [r, h], [r * 0.93, h], [r * 0.9, h * 0.95], [r * 0.75, h * 0.05], [0, h * 0.05]]), 0, 0, 0],
    ];
  },
  lamp: (w, h, d) => {
    const r = Math.min(w, d) / 2;
    return [
      [lathe([[0, 0], [r * 0.62, 0], [r * 0.62, 0.012], [r * 0.1, 0.022], [0, 0.022]]), 0, 0, 0, "metal"],
      [cyl(0.007, 0.007, h * 0.7, 18), 0, h * 0.36, 0, "metal"],
      [lathe([[r * 0.98, h * 0.6], [r * 0.6, h], [r * 0.57, h], [r * 0.95, h * 0.6], [r * 0.98, h * 0.6]]), 0, 0, 0],
      [ball(r * 0.22), 0, h * 0.76, 0, "screen"],
    ];
  },
  backpack: (w, h, d) => [
    [new THREE.CapsuleGeometry(0.5, 0.62, 12, 32).scale(w * 0.94, h / 1.62, d * 0.76), 0, h * 0.5, -d * 0.08],
    [new THREE.CapsuleGeometry(0.5, 0.35, 10, 28).scale(w * 0.7, h * 0.28, d * 0.42), 0, h * 0.29, d * 0.24, "shade"],
    [tube([[-w * 0.1, h * 0.94, -d * 0.1], [0, h * 1.02, -d * 0.12], [w * 0.1, h * 0.94, -d * 0.1]], 0.008), 0, 0, 0, "dark"],
    ...[-1, 1].map((i): Part => [tube([[i * w * 0.2, h * 0.9, -d * 0.35], [i * w * 0.27, h * 0.55, -d * 0.56], [i * w * 0.3, h * 0.12, -d * 0.36]], 0.015), 0, 0, 0, "dark"]),
  ],
  handbag: (w, h, d) => [
    [rbox(w, h * 0.66, d * 0.85, 0.3), 0, h * 0.33, 0],
    [tube([[-w * 0.26, h * 0.62, 0], [-w * 0.2, h * 0.92, 0], [0, h, 0], [w * 0.2, h * 0.92, 0], [w * 0.26, h * 0.62, 0]], 0.008), 0, 0, 0, "dark"],
    [rbox(w * 0.16, h * 0.06, 0.01, 0.4), 0, h * 0.52, d * 0.43, "metal"],
  ],
  headphones: (w, h, d) => {
    const r = w / 2 - h * 0.2;
    return [
      [tube([[-r, h * 0.45, d * 0.28], [-r * 0.85, h * 0.5, -d * 0.2], [0, h * 0.5, -d * 0.46], [r * 0.85, h * 0.5, -d * 0.2], [r, h * 0.45, d * 0.28]], h * 0.1), 0, 0, 0],
      ...[-1, 1].flatMap((i): Part[] => [
        [cyl(d * 0.2, d * 0.2, h * 0.42).rotateZ(Math.PI / 2), i * r, d * 0.2, d * 0.26],
        [new THREE.TorusGeometry(d * 0.15, h * 0.12, 12, 30).rotateY(Math.PI / 2), i * (r - h * 0.24), d * 0.2, d * 0.26, "dark"],
      ]),
    ];
  },
  pen: (w, h, d) => {
    const r = Math.min(h, d) / 2;
    return [
      [cyl(r, r, w * 0.88, 20).rotateZ(Math.PI / 2), w * 0.03, r, 0],
      [cyl(r * 0.25, r, w * 0.09, 20).rotateZ(Math.PI / 2), -w * 0.455, r, 0, "metal"],
      [rbox(w * 0.28, r * 0.35, r * 0.6, 0.4), w * 0.3, r * 2.05, 0, "metal"],
    ];
  },
  "charging cable": (w, h, d) => [
    [tube(Array.from({ length: 60 }, (_, i): [number, number, number] => {
      const t = (i / 59) * Math.PI * 5;
      return [Math.cos(t) * w * (0.3 + 0.015 * i / 6), 0.003 + i * h * 0.008, Math.sin(t) * d * (0.3 + 0.015 * i / 6)];
    }), 0.0022), 0, 0, 0],
    [rbox(0.022, 0.008, 0.012, 0.4), w * 0.44, 0.005, 0, "metal"],
  ],
  "laptop charger": (w, h, d) => [
    [rbox(w, h, d, 0.4), 0, h / 2, 0],
    ...[-1, 1].map((i): Part => [rbox(0.002, 0.006, 0.016, 0.3), i * 0.006, h * 0.6, d / 2 + 0.008, "metal"]),
  ],
  umbrella: (w, h, d) => [
    [cyl(w * 0.2, w * 0.45, d * 0.75, 12).rotateX(Math.PI / 2), 0, h * 0.45, 0.02],
    [tube([[0, h * 0.45, -d * 0.36], [0, h * 0.45, -d * 0.46], [w * 0.3, h * 0.45, -d * 0.5], [w * 0.5, h * 0.45, -d * 0.45]], 0.008), 0, 0, 0, "dark"],
  ],
  "teddy bear": (w, h, d) => {
    const r = Math.min(w, d) / 2;
    return [
      [ball(1).scale(r * 0.9, h * 0.33, r * 0.8), 0, h * 0.32, 0],
      [ball(h * 0.22), 0, h * 0.76, r * 0.06],
      [ball(1).scale(h * 0.1, h * 0.08, h * 0.09), 0, h * 0.71, r * 0.06 + h * 0.18, "light"],
      [ball(h * 0.025), 0, h * 0.74, r * 0.06 + h * 0.26, "dark"],
      ...[-1, 1].flatMap((i): Part[] => [
        [ball(h * 0.075), i * h * 0.17, h * 0.93, 0],
        [ball(h * 0.02), i * h * 0.08, h * 0.8, r * 0.06 + h * 0.2, "dark"],
        [ball(1).scale(h * 0.08, h * 0.17, h * 0.08), i * r * 0.95, h * 0.42, r * 0.12],
        [ball(1).scale(h * 0.1, h * 0.1, h * 0.18), i * r * 0.55, h * 0.1, r * 0.75],
      ]),
    ];
  },
  box: (w, h, d) => [
    [rbox(w, h, d, 0.02), 0, h / 2, 0],
    [new THREE.BoxGeometry(Math.min(0.05, w * 0.2), 0.001, d * 1.001), 0, h, 0, "light"],
    ...[-1, 1].map((i): Part => [new THREE.BoxGeometry(Math.min(0.05, w * 0.2), h * 0.22, 0.001), 0, h * 0.89, i * (d / 2 + 0.0002), "light"]),
  ],
};
MODELS.sunglasses = MODELS.glasses;

const plain: Builder = (w, h, d) => [[rbox(w, h, d, 0.12), 0, h / 2, 0]];

const DEFAULTS: Record<SpaceObject["kind"], number> = { person: 0xe9ebf2, item: 0x9aa3b8, furniture: 0xa6a9b3 };

export interface Model {
  group: THREE.Group;
  materials: THREE.MeshStandardMaterial[];
  size: THREE.Vector3;
  /** People: what swings when they walk. */
  limbs: { leg: THREE.Group[]; arm: THREE.Group[] } | null;
  setColor: (color: string | null | undefined) => void;
  setPaint: (texture: THREE.Texture, face: "top" | "front") => void;
}

export function buildModel(name: string, kind: SpaceObject["kind"], size: [number, number, number], color?: string | null): Model {
  const [w, h, d] = size.map((v) => Math.max(v, 0.004)) as [number, number, number];
  const group = new THREE.Group();
  const standard = (hex: number, roughness: number, metalness = 0) =>
    new THREE.MeshStandardMaterial({ color: hex, roughness, metalness });
  const tones: Record<Tone, THREE.MeshStandardMaterial> = {
    body: standard(DEFAULTS[kind], kind === "person" ? 0.6 : 0.55),
    shade: standard(DEFAULTS[kind], 0.6),
    dark: standard(0x2a2c33, 0.5),
    metal: standard(0xaeb3bd, 0.28, 0.85),
    light: standard(0xe9e6dd, 0.85),
    glass: standard(0x9fb4cc, 0.08, 0.1),
    screen: standard(0x0d1118, 0.16, 0.2),
    soft: standard(0xdfe1e8, 0.9),
    leaf: standard(0x4f8a52, 0.65),
    earth: standard(0x3a2a20, 0.8),
  };
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material, to: THREE.Object3D = group) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = mesh.receiveShadow = true;
    to.add(mesh);
    return mesh;
  };

  let limbs: Model["limbs"] = null;
  if (kind === "person") limbs = figure(h, tones.body, add, group);
  else for (const [geometry, x, y, z, tone = "body"] of (MODELS[name] ?? plain)(w, h, d)) add(geometry, tones[tone]).position.set(x, y, z);

  let painted: { material: THREE.MeshStandardMaterial } | null = null;
  const materials = Object.values(tones);
  const setColor: Model["setColor"] = (hex) => {
    if (!hex || kind === "person") return;
    const c = new THREE.Color(hex);
    const hsl = { h: 0, s: 0, l: 0 };
    c.getHSL(hsl, THREE.SRGBColorSpace);
    // A dim room shouldn't turn everything near black, nor a lamp everything white.
    c.setHSL(hsl.h, Math.min(1, hsl.s * 1.1), THREE.MathUtils.clamp(hsl.l, 0.12, 0.86), THREE.SRGBColorSpace);
    tones.body.color.copy(c);
    tones.shade.color.copy(c).multiplyScalar(hsl.l > 0.25 ? 0.72 : 1.7);
  };
  setColor(color);
  return {
    group,
    materials,
    size: new THREE.Vector3(w, h, d),
    limbs,
    setColor,
    setPaint: (texture, face) => {
      const front = face === "front";
      if (front && name !== "monitor") return texture.dispose();
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 8;
      if (painted) {
        painted.material.map?.dispose();
        painted.material.map = texture;
        painted.material.needsUpdate = true;
        return;
      }
      const material = new THREE.MeshStandardMaterial({ map: texture, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2 });
      if (front) {
        material.emissive.set(0xffffff);
        material.emissiveMap = texture;
        material.emissiveIntensity = 0.35; // it is a lit screen
      }
      // Top: the picture's upper edge is the far side of the thing.
      const panel = Math.min(h * 0.78, w * 0.62);
      const geometry = front
        ? new THREE.PlaneGeometry(w - 0.01, panel - 0.012)
        : new THREE.PlaneGeometry(w * 0.985, d * 0.985).rotateX(-Math.PI / 2);
      const mesh = add(geometry, material);
      mesh.castShadow = false;
      painted = { material };
      if (front) mesh.position.set(0, h - panel / 2 + 0.001, 0.0135);
      else mesh.position.y = name === "keyboard" ? h * 0.9 + 0.0008 : h + 0.0012;
      materials.push(material);
    },
  };
}

const SEAT = 0.52; // m

/** A smooth neutral figure: no likeness, just where someone is, how tall, and
 * whether they stand, sit or walk. */
function figure(
  h: number,
  skin: THREE.Material,
  add: (g: THREE.BufferGeometry, m: THREE.Material, to?: THREE.Object3D) => THREE.Mesh,
  group: THREE.Group,
): NonNullable<Model["limbs"]> {
  const sitting = h < 1.35;
  // Seated, the head is about 0.83 of a body unit above the hips, and those are at
  // chair height. A lower "head" means only hands were in the picture.
  const u = sitting ? THREE.MathUtils.clamp((h - SEAT) / 0.83, 0.88, 1.05) : h / 1.75;
  const hip = sitting ? SEAT : 0.92 * u;
  const limb = (a: number, b: number, length: number) =>
    lathe([[0, 0.02 * u], [a * 0.75, 0.012 * u], [a, -0.04 * u], [(a + b) / 2, -length * 0.55], [b, -length], [b * 0.8, -length - b * 0.6], [0, -length - b]], 24);

  const torso = add(
    lathe([[0, 0], [0.125, 0.01], [0.152, 0.08], [0.135, 0.2], [0.15, 0.34], [0.178, 0.46], [0.165, 0.53], [0.075, 0.575], [0.052, 0.6], [0.05, 0.66], [0, 0.665]].map(([x, y]): [number, number] => [x * u, y * u]), 40),
    skin, group,
  );
  torso.scale.z = 0.66;
  torso.position.y = hip - 0.04 * u;
  const head = add(new THREE.SphereGeometry(0.112 * u, 36, 28), skin, group);
  head.scale.set(0.84, 1.1, 0.98);
  head.position.set(0, hip + 0.715 * u, 0.012 * u);

  const leg: THREE.Group[] = [];
  const arm: THREE.Group[] = [];
  for (const side of [-1, 1]) {
    const thigh = new THREE.Group();
    thigh.position.set(side * 0.085 * u, hip, 0);
    add(limb(0.078 * u, 0.055 * u, 0.43 * u), skin, thigh);
    const shin = new THREE.Group();
    shin.position.y = -0.43 * u;
    add(new THREE.SphereGeometry(0.054 * u, 22, 16), skin, shin);
    add(limb(0.054 * u, 0.037 * u, 0.42 * u), skin, shin);
    const foot = add(new RoundedBoxGeometry(0.085 * u, 0.06 * u, 0.24 * u, 4, 0.028 * u), skin, shin);
    foot.position.set(0, -0.43 * u, 0.06 * u);
    thigh.add(shin);
    if (sitting) {
      thigh.rotation.x = -1.5;
      thigh.rotation.z = side * 0.12;
      shin.rotation.x = 1.5;
      shin.scale.y = (SEAT - 0.02) / (0.46 * u);
    }
    group.add(thigh);
    leg.push(thigh);

    const upper = new THREE.Group();
    upper.position.set(side * 0.188 * u, hip + 0.45 * u, 0);
    upper.rotation.z = side * 0.09;
    add(new THREE.SphereGeometry(0.047 * u, 20, 16), skin, upper);
    add(limb(0.046 * u, 0.037 * u, 0.29 * u), skin, upper);
    const fore = new THREE.Group();
    fore.position.y = -0.29 * u;
    fore.rotation.x = sitting ? -1.1 : -0.22;
    add(new THREE.SphereGeometry(0.0365 * u, 18, 14), skin, fore);
    add(limb(0.037 * u, 0.026 * u, 0.26 * u), skin, fore);
    const hand = add(new THREE.SphereGeometry(0.04 * u, 18, 14), skin, fore);
    hand.scale.set(0.6, 1.25, 0.9);
    hand.position.y = -0.295 * u;
    upper.add(fore);
    if (sitting) upper.rotation.x = -0.35;
    group.add(upper);
    arm.push(upper);
  }
  return { leg: sitting ? [] : leg, arm: sitting ? [] : arm };
}

/** Fade without paying for see-through drawing while fully visible. */
export function fade(materials: THREE.MeshStandardMaterial[], opacity: number): void {
  for (const m of materials) {
    const clear = opacity < 0.99;
    if (m.transparent !== clear) {
      m.transparent = clear;
      m.needsUpdate = true;
    }
    m.opacity = clear ? opacity : 1;
    m.depthWrite = opacity > 0.4;
  }
}

/** A size that differs this much needs a new model; smaller changes just stretch it. */
export function outgrown(model: Model, size: [number, number, number]): boolean {
  return model.size.toArray().some((built, i) => Math.abs(Math.max(size[i], 0.004) / built - 1) > 0.12);
}

export function disposeTree(root: THREE.Object3D): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    mesh.geometry?.dispose();
    const m = mesh.material;
    for (const x of Array.isArray(m) ? m : m ? [m] : []) {
      (x as THREE.MeshStandardMaterial).map?.dispose();
      x.dispose();
    }
  });
}
