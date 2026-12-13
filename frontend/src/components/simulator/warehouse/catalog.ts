/**
 * The simulated warehouse's products and its default floor plan.
 * Plain data, no browser APIs.
 */

export interface Sku {
  code: string;
  name: string;
  /** Plural unit the quantity is counted in. */
  unit: string;
  /** How many fit in its bin. */
  max: number;
  /** At or below this, it needs restocking. */
  reorder: number;
  /** Suppliers sell it in multiples of this. */
  pack: number;
  /** Smallest and largest quantity one order line takes. */
  pick: [number, number];
  /** How often it is ordered, relative to the others. */
  demand: number;
  /** Needs a forklift (pallets, heavy goods). */
  heavy: boolean;
}

const s = (
  code: string,
  name: string,
  unit: string,
  max: number,
  reorder: number,
  pack: number,
  pick: [number, number],
  demand: number,
  heavy = false,
): Sku => ({ code, name, unit, max, reorder, pack, pick, demand, heavy });

export const SKUS: Sku[] = [
  // Pallets, moved by forklift
  s("PAL-1001", "Paper towels, pallet of 48 packs", "pallets", 6, 2, 1, [1, 1], 3, true),
  s("PAL-1002", "Bottled water 24 × 500 ml, pallet", "pallets", 8, 3, 2, [1, 2], 4, true),
  s("PAL-1003", "Copy paper A4, pallet of 40 reams", "pallets", 6, 2, 1, [1, 1], 3, true),
  s("PAL-1004", "Cat litter 10 kg, pallet", "pallets", 5, 2, 1, [1, 1], 2, true),
  s("PAL-1005", "Wood pellets 15 kg, pallet", "pallets", 4, 1, 1, [1, 1], 1, true),
  s("PAL-1006", "Cement 25 kg bags, pallet", "pallets", 4, 1, 1, [1, 1], 1, true),
  s("PAL-1007", "Dog food 12 kg, pallet", "pallets", 5, 2, 1, [1, 1], 2, true),
  s("PAL-1008", "Rice 10 kg sacks, pallet", "pallets", 5, 2, 1, [1, 1], 2, true),
  s("PAL-1009", "Laundry detergent 5 L, pallet", "pallets", 5, 2, 1, [1, 1], 2, true),
  s("PAL-1010", "Toilet paper 48 rolls, pallet", "pallets", 8, 3, 2, [1, 2], 4, true),
  s("FUR-2001", "Office chair, mesh", "pcs", 16, 4, 4, [1, 3], 2, true),
  s("FUR-2002", "Standing desk frame", "pcs", 12, 3, 4, [1, 2], 1, true),
  // Hardware
  s("HW-3001", "Bolts M8 × 40, box of 100", "boxes", 120, 30, 20, [4, 16], 4),
  s("HW-3002", "Hex nuts M8, box of 200", "boxes", 120, 30, 20, [4, 16], 4),
  s("HW-3003", "Washers M8, box of 200", "boxes", 100, 25, 20, [4, 12], 3),
  s("HW-3004", "Wood screws 4 × 40, box of 500", "boxes", 80, 20, 10, [2, 10], 3),
  s("HW-3005", "Cable ties 300 mm, bag of 100", "bags", 150, 40, 25, [5, 20], 4),
  s("HW-3006", "Duct tape 50 mm, silver", "rolls", 96, 24, 12, [6, 18], 3),
  s("HW-3007", "Packing tape 48 mm, case of 36", "cases", 40, 10, 5, [1, 4], 3),
  s("HW-3008", "Padlock 40 mm, keyed alike", "pcs", 60, 15, 10, [2, 8], 1),
  s("HW-3009", "Extension cord 5 m", "pcs", 50, 12, 10, [2, 6], 2),
  s("HW-3010", "LED bulb E27 9 W, pack of 4", "packs", 120, 30, 20, [5, 15], 3),
  // Safety
  s("SAF-4001", "Nitrile gloves L, box of 100", "boxes", 100, 25, 20, [4, 14], 4),
  s("SAF-4002", "Safety glasses, clear", "pcs", 80, 20, 10, [3, 10], 2),
  s("SAF-4003", "Hi-vis vest, size M", "pcs", 60, 15, 10, [2, 8], 2),
  s("SAF-4004", "Hard hat, white", "pcs", 40, 10, 5, [1, 5], 1),
  s("SAF-4005", "Fire extinguisher 6 kg", "pcs", 24, 6, 4, [1, 3], 1),
  s("SAF-4006", "First aid kit, workplace", "pcs", 30, 8, 5, [1, 4], 1),
  // Electronics
  s("EL-5001", "Monitor 27\" 1440p", "pcs", 24, 6, 4, [1, 4], 3),
  s("EL-5002", "Monitor 24\" 1080p", "pcs", 30, 8, 5, [1, 5], 3),
  s("EL-5003", "Wireless mouse", "pcs", 80, 20, 10, [2, 10], 3),
  s("EL-5004", "Keyboard, US layout", "pcs", 60, 15, 10, [2, 8], 2),
  s("EL-5005", "USB-C cable 2 m", "pcs", 150, 40, 25, [5, 20], 4),
  s("EL-5006", "HDMI cable 2 m", "pcs", 120, 30, 20, [4, 15], 3),
  s("EL-5007", "Webcam 1080p", "pcs", 40, 10, 5, [1, 5], 2),
  s("EL-5008", "Wi-Fi 6 router", "pcs", 30, 8, 5, [1, 4], 2),
  s("EL-5009", "AA batteries, pack of 24", "packs", 100, 25, 20, [4, 12], 4),
  s("EL-5010", "Laptop stand, aluminium", "pcs", 40, 10, 5, [1, 5], 1),
  // Packaging and shipping
  s("PK-6001", "Cardboard boxes, medium, bundle of 25", "bundles", 60, 15, 10, [2, 8], 3),
  s("PK-6002", "Bubble wrap 50 m roll", "rolls", 40, 10, 5, [1, 5], 2),
  s("PK-6003", "Thermal labels 100 × 150, roll", "rolls", 80, 20, 10, [3, 10], 3),
  s("PK-6004", "Stretch film 500 mm", "rolls", 48, 12, 6, [2, 6], 2),
  // Food and cleaning
  s("FD-7001", "Coffee beans 1 kg", "bags", 60, 15, 10, [2, 8], 3),
  s("FD-7002", "Olive oil 1 L, case of 12", "cases", 40, 10, 5, [1, 5], 2),
  s("FD-7003", "Canned tomatoes, case of 24", "cases", 50, 12, 10, [2, 6], 2),
  s("FD-7004", "Instant noodles, case of 30", "cases", 60, 15, 10, [2, 8], 3),
  s("CL-8001", "Hand soap 500 ml, case of 12", "cases", 40, 10, 5, [1, 5], 2),
  s("CL-8002", "Disinfectant spray, case of 12", "cases", 40, 10, 5, [1, 5], 2),
  s("CL-8003", "Trash bags 60 L, roll of 50", "rolls", 100, 25, 20, [4, 12], 3),
];

/* ---------- Floor plan ----------
 * A regional e-commerce fulfilment centre. Trucks unload at the receiving
 * docks on the top wall; goods are staged, then put away into tall pallet
 * racks (reserve, zone R) or onto shelving for fast movers (forward pick,
 * zone P). Orders are picked, packed at the pack-and-ship station and leave
 * from the shipping docks on the bottom wall.
 */

/** Floor size in metres (one grid cell is one metre). */
export const FLOOR_W = 40;
export const FLOOR_H = 32;
/** Truck yard outside each dock wall, in metres. */
export const YARD_H = 4;
/** Each bay is this many cells long. */
export const BAY_W = 2;

export type RackDir = "h" | "v";
/** R: reserve pallet racks. P: forward-pick shelving. */
export type Zone = "R" | "P";

export const ZONE_INFO: Record<Zone, { name: string; levels: number }> = {
  R: { name: "Pallet rack", levels: 4 },
  P: { name: "Pick shelving", levels: 3 },
};

export interface Rack {
  id: string;
  zone: Zone;
  /** Aisle number in bin labels, e.g. 7 in R-07-B-3. */
  aisle: number;
  /** Top-left cell. */
  x: number;
  y: number;
  bays: number;
  dir: RackDir;
}

export const rackLabel = (r: Pick<Rack, "zone" | "aisle">) => `${r.zone}-${String(r.aisle).padStart(2, "0")}`;
/** Bays are lettered A, B, C… along the rack. */
export const bayLetter = (bay: number) => String.fromCharCode(65 + (bay % 26));

export interface Camera {
  id: string;
  /** Number shown as "Camera N". */
  n: number;
  /** Cell it hangs over. */
  x: number;
  y: number;
  /** Degrees, 0 points right, 90 points down. */
  angle: number;
  fov: number;
  range: number;
}

export interface Layout {
  version: 2;
  racks: Rack[];
  cameras: Camera[];
}

export interface Dock {
  id: string;
  /** "in" docks are on the top wall, "out" docks on the bottom wall. */
  kind: "in" | "out";
  label: string;
  /** Left cell of the door. */
  x: number;
  width: number;
}

export const DOCKS: Dock[] = [
  { id: "in-1", kind: "in", label: "RECV 1", x: 3, width: 4 },
  { id: "in-2", kind: "in", label: "RECV 2", x: 9, width: 4 },
  { id: "in-3", kind: "in", label: "RECV 3", x: 15, width: 4 },
  { id: "in-4", kind: "in", label: "RECV 4", x: 21, width: 4 },
  { id: "out-1", kind: "out", label: "SHIP 1", x: 15, width: 4 },
  { id: "out-2", kind: "out", label: "SHIP 2", x: 21, width: 4 },
  { id: "out-3", kind: "out", label: "SHIP 3", x: 27, width: 4 },
  { id: "out-4", kind: "out", label: "SHIP 4", x: 33, width: 4 },
];

/** Where pickers drop orders to be packed: the pack-and-ship station row. */
export const PACK_Y = 25;
/** x of each forklift charger, along the back of the charging area; the forklift parks just north of it. */
export const CHARGERS = [2.5, 5.5, 8.5];

/** Things standing on the floor besides racks, as building3d.ts draws them (metres).
 * Nobody walks or drives through them; they are too low to block a camera's view. */
export const FURNITURE: { kind: "conveyor" | "table" | "pallet" | "charger" | "jack"; x: number; y: number; w: number; h: number }[] = [
  ...DOCKS.filter((d) => d.kind === "out").flatMap((d) => {
    const cx = d.x + d.width / 2;
    const cy = PACK_Y + 1.8;
    return [
      { kind: "conveyor" as const, x: cx - 3.4, y: cy - 0.35, w: 2.4, h: 0.7 },
      // The table with the paper roll at its end
      { kind: "table" as const, x: cx - 1, y: cy - 0.44, w: 2.97, h: 0.88 },
      // Outbound pallet at the staging line
      { kind: "pallet" as const, x: d.x + 0.1, y: 28.9, w: 1.2, h: 1 },
    ];
  }),
  ...CHARGERS.map((x) => ({ kind: "charger" as const, x: x - 0.28, y: 29.45, w: 0.56, h: 0.3 })),
  { kind: "jack", x: 8.4, y: 29.33, w: 1.68, h: 0.54 },
];

/** Areas painted on the floor; decoration only. "label" zones are just a caption. */
export const ZONES: { label: string; x: number; y: number; w: number; h: number; kind: "in" | "out" | "work" | "label" }[] = [
  { label: "Receiving & staging", x: 2, y: 1, w: 25, h: 4, kind: "in" },
  { label: "Reserve · pallet racks", x: 3, y: 5.6, w: 20, h: 1, kind: "label" },
  { label: "Forward pick", x: 29, y: 6.6, w: 9, h: 1, kind: "label" },
  { label: "Pack & ship", x: 14, y: 24, w: 24, h: 4, kind: "work" },
  { label: "Shipping staging", x: 14, y: 28, w: 24, h: 3, kind: "out" },
  { label: "Forklift charging", x: 1, y: 25, w: 9, h: 5, kind: "work" },
];

const reserve = (aisle: number, y: number): Rack => ({ id: `r${aisle}`, zone: "R", aisle, x: 3, y, bays: 12, dir: "h" });
const shelf = (aisle: number, x: number): Rack => ({ id: `p${aisle}`, zone: "P", aisle, x, y: 9, bays: 5, dir: "v" });

export const PRESET_LAYOUT: Layout = {
  version: 2,
  racks: [
    reserve(1, 8),
    reserve(2, 9),
    reserve(3, 13),
    reserve(4, 14),
    reserve(5, 18),
    reserve(6, 19),
    shelf(1, 30),
    shelf(2, 31),
    shelf(3, 34),
    shelf(4, 35),
  ],
  cameras: [
    { id: "c1", n: 1, x: 13, y: 1, angle: 90, fov: 110, range: 9 },
    { id: "c2", n: 2, x: 0, y: 11, angle: 0, fov: 60, range: 22 },
    { id: "c3", n: 3, x: 27, y: 21, angle: 180, fov: 60, range: 22 },
    { id: "c4", n: 4, x: 32, y: 7, angle: 90, fov: 50, range: 14 },
    { id: "c5", n: 5, x: 26, y: 23, angle: 90, fov: 120, range: 9 },
    { id: "c6", n: 6, x: 39, y: 29, angle: 180, fov: 50, range: 22 },
  ],
};
