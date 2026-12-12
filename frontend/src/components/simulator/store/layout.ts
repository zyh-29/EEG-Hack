/**
 * The simulated store: floor plan, shelves, products and cameras.
 * Plain data, shared by the simulator, the floor-plan editor and the kiosk.
 * All positions are in grid cells (one cell is about half a metre).
 */

export interface Product {
  id: string;
  name: string;
  price: number;
  /** Units on the shelf when the layout is created or restocked. */
  max: number;
  stock: number;
  /** Extra words a shopper might search for. */
  keywords?: string[];
  /** Small, valuable items (batteries, painkillers) are what a concealment usually involves. */
  small?: boolean;
}

export type ShelfKind = "shelf" | "fridge" | "rack";

export interface Shelf {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  aisle: number;
  label: string;
  /** Drawn differently: fridges along the back wall, round racks in Apparel. */
  kind?: ShelfKind;
  products: Product[];
}

export interface Camera {
  id: string;
  name: string;
  /** Position in cells (may be on a half cell). */
  x: number;
  y: number;
  /** Direction it faces, in degrees: 0 is right, 90 is down. */
  angle: number;
  /** Width of the view, in degrees. */
  fov: number;
  /** How far it sees, in cells. */
  range: number;
}

export interface Rect {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
}

export interface Door {
  kind: "entrance" | "exit";
  /** First cell of the gap in the front (bottom) wall, and how many cells wide it is. */
  x: number;
  w: number;
}

/** A customer tablet on a stand. It takes up one cell. */
export interface Kiosk {
  id: string;
  name: string;
  x: number;
  y: number;
  /** Which way the screen points, in degrees: 0 is right, 90 is down. Customers stand on that side. */
  facing: number;
}

export interface Aisle {
  id: number;
  /** Short sign above the aisle, e.g. "E1". */
  code: string;
  name: string;
  /** Department id. */
  dept: string;
}

export interface Department {
  id: string;
  name: string;
  /** Floor tint hue. */
  hue: number;
  zones: { x: number; y: number; w: number; h: number }[];
}

export interface StoreLayout {
  version: 2;
  name: string;
  w: number;
  h: number;
  departments: Department[];
  aisles: Aisle[];
  shelves: Shelf[];
  cameras: Camera[];
  /** Checkout lanes and self-checkout stations; the pay spot is beside each. */
  counters: Rect[];
  /** Other things nobody walks through: guest services, café, service counters. */
  fixtures: Rect[];
  doors: Door[];
  kiosks: Kiosk[];
}

export const LAYOUT_KEY = "recall.sim.store.layout.v2";
export const STOCK_KEY = "recall.sim.store.stock.v2";

type P = [name: string, price: number, max: number, keywords?: string, small?: boolean];

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function makeProducts(list: P[]): Product[] {
  return list.map(([name, price, max, keywords, small]) => ({
    id: slug(name),
    name,
    price,
    max,
    stock: max,
    keywords: keywords?.split(" "),
    small,
  }));
}

const DEPARTMENTS: Department[] = [
  { id: "grocery", name: "Grocery", hue: 140, zones: [{ x: 5, y: 10, w: 15, h: 21 }, { x: 1, y: 1, w: 37, h: 5 }] },
  { id: "home", name: "Home & Kitchen", hue: 35, zones: [{ x: 22, y: 10, w: 10, h: 21 }] },
  { id: "electronics", name: "Electronics", hue: 210, zones: [{ x: 34, y: 10, w: 10, h: 21 }] },
  { id: "beauty", name: "Beauty", hue: 320, zones: [{ x: 46, y: 10, w: 5, h: 21 }] },
  { id: "toys", name: "Toys", hue: 265, zones: [{ x: 53, y: 10, w: 5, h: 21 }] },
  { id: "apparel", name: "Apparel", hue: 185, zones: [{ x: 60, y: 10, w: 7, h: 21 }] },
  { id: "pharmacy", name: "Pharmacy", hue: 160, zones: [{ x: 45, y: 1, w: 26, h: 5 }] },
  { id: "seasonal", name: "Seasonal", hue: 50, zones: [{ x: 56, y: 35, w: 15, h: 7 }] },
];

/** The preset aisles: department, sign, name, and the products on its left and right shelves. */
const AISLES: { dept: string; code: string; name: string; x: number; left: P[]; right: P[] }[] = [
  {
    dept: "grocery",
    code: "G1",
    name: "Pantry",
    x: 5,
    left: [
      ["Spaghetti", 1.89, 16, "pasta noodles"],
      ["Marinara Sauce", 3.99, 12, "pasta sauce tomato"],
      ["Jasmine Rice (2 lb)", 4.49, 10, "rice"],
    ],
    right: [
      ["Chicken Noodle Soup", 2.49, 14, "soup canned"],
      ["Extra Virgin Olive Oil", 10.99, 8, "oil cooking", true],
    ],
  },
  {
    dept: "grocery",
    code: "G2",
    name: "Snacks & Candy",
    x: 10,
    left: [
      ["Sea Salt Potato Chips", 3.99, 14, "crisps chips"],
      ["Tortilla Chips", 3.79, 12, "nachos chips"],
      ["Trail Mix", 6.49, 10, "nuts snack", true],
    ],
    right: [
      ["Dark Chocolate Bar", 2.79, 24, "candy chocolate", true],
      ["Gummy Bears", 1.99, 20, "candy sweets"],
    ],
  },
  {
    dept: "grocery",
    code: "G3",
    name: "Drinks & Coffee",
    x: 15,
    left: [
      ["Sparkling Water (8 pk)", 5.99, 10, "seltzer soda water"],
      ["Cola (12 pk)", 7.49, 10, "soda coke pop"],
      ["Energy Drink", 2.99, 24, "redbull caffeine", true],
    ],
    right: [
      ["Ground Coffee", 9.99, 10, "coffee beans", true],
      ["Spring Water (24 pk)", 5.49, 8, "water bottled"],
    ],
  },
  {
    dept: "home",
    code: "H1",
    name: "Kitchen",
    x: 22,
    left: [
      ["Nonstick Frying Pan", 24.99, 6, "skillet pan cookware"],
      ["Chef's Knife", 29.99, 6, "knife kitchen", true],
    ],
    right: [
      ["Glass Food Storage Set", 19.99, 8, "containers tupperware"],
      ["Drip Coffee Maker", 39.99, 5, "coffee machine"],
    ],
  },
  {
    dept: "home",
    code: "H2",
    name: "Bed & Bath",
    x: 27,
    left: [
      ["Bath Towel", 9.99, 12, "towels bathroom"],
      ["Queen Sheet Set", 34.99, 6, "bedding sheets"],
    ],
    right: [
      ["Scented Candle", 12.99, 10, "candles"],
      ["LED Desk Lamp", 22.99, 6, "light lamp"],
    ],
  },
  {
    dept: "electronics",
    code: "E1",
    name: "Audio & Phones",
    x: 34,
    left: [
      ["Wireless Earbuds", 79.99, 6, "headphones airpods bluetooth", true],
      ["Bluetooth Speaker", 49.99, 6, "speaker audio"],
    ],
    right: [
      ["USB-C Charger", 19.99, 10, "charger cable phone", true],
      ["Phone Case", 24.99, 10, "iphone case cover", true],
    ],
  },
  {
    dept: "electronics",
    code: "E2",
    name: "Gaming & Accessories",
    x: 39,
    left: [
      ["AA Batteries (8 pk)", 9.99, 12, "battery batteries", true],
      ["Game Controller", 59.99, 5, "gamepad gaming xbox playstation", true],
      ["Video Game", 59.99, 8, "games console", true],
    ],
    right: [
      ["Smart Watch", 199.99, 4, "watch fitness", true],
      ["64 GB SD Card", 14.99, 10, "memory card storage", true],
    ],
  },
  {
    dept: "beauty",
    code: "B1",
    name: "Beauty & Personal Care",
    x: 46,
    left: [
      ["Mint Toothpaste", 3.99, 12, "teeth dental", true],
      ["Shampoo", 6.99, 10, "hair", true],
      ["Face Moisturizer", 14.99, 8, "skincare lotion cream", true],
    ],
    right: [
      ["Mascara", 11.99, 10, "makeup cosmetics", true],
      ["Razor Blades (4 pk)", 17.99, 8, "shaving razors", true],
    ],
  },
  {
    dept: "toys",
    code: "T1",
    name: "Toys & Games",
    x: 53,
    left: [
      ["Building Bricks Set", 39.99, 6, "lego blocks"],
      ["Plush Teddy Bear", 14.99, 8, "stuffed animal soft toy"],
    ],
    right: [
      ["Family Board Game", 24.99, 6, "boardgame games"],
      ["1000-Piece Puzzle", 16.99, 6, "jigsaw puzzle"],
    ],
  },
];

const APPAREL: { code: string; name: string; x: number; items: P[] }[] = [
  {
    code: "A1",
    name: "Women's",
    x: 60,
    items: [
      ["Women's Denim Jeans", 29.99, 10, "jeans pants"],
      ["Women's Cardigan", 27.99, 8, "sweater knit"],
      ["Leggings", 19.99, 12, "yoga pants"],
      ["Rain Jacket", 44.99, 6, "coat raincoat"],
    ],
  },
  {
    code: "A2",
    name: "Men's & Kids'",
    x: 64,
    items: [
      ["Men's T-Shirts (3 pk)", 19.99, 10, "tees shirts"],
      ["Men's Chinos", 29.99, 8, "pants trousers khakis"],
      ["Hooded Sweatshirt", 24.99, 8, "hoodie sweater"],
      ["Kids' Pajamas", 14.99, 10, "pyjamas sleepwear children"],
    ],
  },
];

/**
 * Kiosks stand where people stop to look around. Their screens face the front of
 * the store, so a customer looks the same way as the map: up is straight ahead.
 */
const KIOSKS: Kiosk[] = [
  { id: "kiosk-entrance", name: "Entrance", x: 10, y: 36, facing: 90 },
  { id: "kiosk-electronics", name: "Electronics", x: 34, y: 29, facing: 90 },
  { id: "kiosk-apparel", name: "Apparel", x: 63, y: 31, facing: 90 },
  { id: "kiosk-back", name: "Back of store", x: 41, y: 4, facing: 90 },
];

/** The preset: "Demo Superstore", a 72 x 44 cell big-box store. */
export function defaultLayout(): StoreLayout {
  const shelves: Shelf[] = [];
  const aisles: Aisle[] = [];
  let id = 1;
  for (const a of AISLES) {
    const n = id++;
    aisles.push({ id: n, code: a.code, name: a.name, dept: a.dept });
    const h = a.dept === "electronics" ? 12 : 18;
    shelves.push({ id: `${a.code}l`.toLowerCase(), x: a.x, y: 11, w: 1, h, aisle: n, label: `${a.code}L`, products: makeProducts(a.left) });
    shelves.push({ id: `${a.code}r`.toLowerCase(), x: a.x + 4, y: 11, w: 1, h, aisle: n, label: `${a.code}R`, products: makeProducts(a.right) });
  }
  for (const a of APPAREL) {
    const n = id++;
    aisles.push({ id: n, code: a.code, name: a.name, dept: "apparel" });
    a.items.forEach((item, i) =>
      shelves.push({
        id: `${a.code}-${i + 1}`.toLowerCase(),
        x: a.x,
        y: 11 + i * 5,
        w: 2,
        h: 2,
        aisle: n,
        label: `${a.code}-${i + 1}`,
        kind: "rack",
        products: makeProducts([item]),
      }),
    );
  }
  // Fridges along the back wall.
  const fridge = id++;
  aisles.push({ id: fridge, code: "G4", name: "Dairy & Frozen", dept: "grocery" });
  const coolers: P[][] = [
    [
      ["Whole Milk (1 gal)", 4.19, 16, "milk"],
      ["Oat Milk", 4.99, 12, "milk dairy-free vegan"],
    ],
    [
      ["Large Eggs (12)", 3.89, 14, "egg dozen"],
      ["Greek Yogurt", 1.49, 20, "yoghurt"],
      ["Sharp Cheddar Cheese", 5.29, 10, "cheese", true],
    ],
    [
      ["Orange Juice", 4.69, 12, "oj juice"],
      ["Vanilla Ice Cream", 5.99, 10, "frozen dessert"],
    ],
  ];
  coolers.forEach((list, i) =>
    shelves.push({ id: `g4-${i + 1}`, x: 3 + i * 12, y: 1, w: 10, h: 1, aisle: fridge, label: `G4-${i + 1}`, kind: "fridge", products: makeProducts(list) }),
  );
  // Pharmacy: over-the-counter shelves in front of the prescription counter.
  const pharmacy = id++;
  aisles.push({ id: pharmacy, code: "P1", name: "Pharmacy & Health", dept: "pharmacy" });
  shelves.push({
    id: "p1l",
    x: 47,
    y: 4,
    w: 9,
    h: 1,
    aisle: pharmacy,
    label: "P1L",
    products: makeProducts([
      ["Ibuprofen (100 ct)", 8.49, 10, "painkiller advil medicine", true],
      ["Allergy Relief", 12.99, 8, "antihistamine medicine", true],
      ["Vitamin D", 9.99, 10, "vitamins supplements", true],
    ]),
  });
  shelves.push({
    id: "p1r",
    x: 58,
    y: 4,
    w: 9,
    h: 1,
    aisle: pharmacy,
    label: "P1R",
    products: makeProducts([
      ["First Aid Kit", 15.99, 6, "bandages plasters"],
      ["Hand Sanitizer", 2.99, 16, "hand gel", true],
    ]),
  });
  // Seasonal, by the front.
  const seasonal = id++;
  aisles.push({ id: seasonal, code: "S1", name: "Holiday", dept: "seasonal" });
  shelves.push({
    id: "s1l",
    x: 58,
    y: 36,
    w: 11,
    h: 1,
    aisle: seasonal,
    label: "S1L",
    products: makeProducts([
      ["String Lights", 12.99, 10, "christmas holiday lights fairy"],
      ["Wrapping Paper", 6.99, 14, "gift wrap christmas"],
    ]),
  });
  shelves.push({
    id: "s1r",
    x: 58,
    y: 40,
    w: 11,
    h: 1,
    aisle: seasonal,
    label: "S1R",
    products: makeProducts([
      ["Ornament Set", 14.99, 8, "christmas tree decorations baubles"],
      ["Gift Bags (6 pk)", 7.99, 12, "gift bag present"],
    ]),
  });

  return {
    version: 2,
    name: "Demo Superstore",
    w: 72,
    h: 44,
    departments: DEPARTMENTS,
    aisles,
    shelves,
    cameras: [
      { id: "c1", name: "Entrance", x: 5, y: 42.4, angle: -60, fov: 80, range: 14 },
      { id: "c2", name: "Exit doors", x: 16, y: 42.4, angle: -120, fov: 80, range: 13 },
      { id: "c3", name: "Checkout", x: 33, y: 42.4, angle: -90, fov: 110, range: 10 },
      { id: "c4", name: "Grocery", x: 12.5, y: 8.5, angle: 90, fov: 45, range: 22 },
      { id: "c5", name: "Electronics", x: 39, y: 8.5, angle: 90, fov: 55, range: 18 },
      { id: "c6", name: "Beauty", x: 48.5, y: 8.5, angle: 90, fov: 24, range: 22 },
      { id: "c7", name: "Pharmacy", x: 70.4, y: 1.6, angle: 175, fov: 55, range: 26 },
      { id: "c8", name: "Seasonal", x: 70.4, y: 42.4, angle: -150, fov: 60, range: 15 },
    ],
    counters: [
      ...[22, 26, 30, 34, 38].map((x, i) => ({ id: `k${i + 1}`, x, y: 37, w: 1, h: 3, label: `Lane ${i + 1}` })),
      ...[44, 47, 50].map((x, i) => ({ id: `sc${i + 1}`, x, y: 38, w: 1, h: 1, label: i === 1 ? "Self-checkout" : undefined })),
    ],
    fixtures: [
      { id: "cafe", x: 1, y: 35, w: 4, h: 1, label: "Café" },
      { id: "cafe-t1", x: 1, y: 38, w: 1, h: 1 },
      { id: "cafe-t2", x: 3, y: 38, w: 1, h: 1 },
      { id: "cafe-t3", x: 1, y: 40, w: 1, h: 1 },
      { id: "cafe-t4", x: 3, y: 40, w: 1, h: 1 },
      { id: "guest", x: 16, y: 37, w: 4, h: 1, label: "Guest services" },
      { id: "rx", x: 50, y: 1, w: 14, h: 1, label: "Pharmacy counter" },
      { id: "elx", x: 35, y: 26, w: 8, h: 1, label: "Electronics counter" },
    ],
    doors: [
      { kind: "entrance", x: 6, w: 4 },
      { kind: "exit", x: 11, w: 4 },
    ],
    kiosks: KIOSKS.map((k) => ({ ...k })),
  };
}

function isLayout(v: unknown): v is StoreLayout {
  if (!v || typeof v !== "object") return false;
  const l = v as Partial<StoreLayout>;
  return (
    l.version === 2 &&
    typeof l.w === "number" &&
    typeof l.h === "number" &&
    Array.isArray(l.shelves) &&
    Array.isArray(l.cameras) &&
    Array.isArray(l.aisles) &&
    Array.isArray(l.counters) &&
    Array.isArray(l.fixtures) &&
    Array.isArray(l.departments) &&
    Array.isArray(l.doors)
  );
}

/** Plans saved before kiosks existed get the preset ones, wherever they still fit. */
function withKiosks(l: StoreLayout): StoreLayout {
  if (Array.isArray(l.kiosks)) return l;
  const things = [...l.shelves, ...l.counters, ...l.fixtures];
  const open = (x: number, y: number) =>
    x >= 1 && y >= 1 && x < l.w - 1 && y < l.h - 1 && !things.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
  return { ...l, kiosks: KIOSKS.filter((k) => open(k.x, k.y) && open(k.x, k.y + 1)).map((k) => ({ ...k })) };
}

/** The saved layout, or the preset. Only call in the browser. */
export function loadLayout(): StoreLayout {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isLayout(parsed)) return withKiosks(parsed);
    }
  } catch {
    // Private mode or a broken save: fall back to the preset.
  }
  return defaultLayout();
}

export function saveLayout(layout: StoreLayout): void {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // Storage full or blocked; the layout still works for this visit.
  }
}

export function clearSavedLayout(): void {
  try {
    localStorage.removeItem(LAYOUT_KEY);
    localStorage.removeItem(STOCK_KEY);
  } catch {
    // ignore
  }
}

/** Live stock written by the running simulator, so the kiosk can show it. */
export function loadStock(): Record<string, number> | null {
  try {
    const raw = localStorage.getItem(STOCK_KEY);
    if (!raw) return null;
    const v: unknown = JSON.parse(raw);
    return v && typeof v === "object" ? (v as Record<string, number>) : null;
  } catch {
    return null;
  }
}

export function saveStock(stock: Record<string, number>): void {
  try {
    localStorage.setItem(STOCK_KEY, JSON.stringify(stock));
  } catch {
    // ignore
  }
}

export function aisleName(layout: StoreLayout, aisle: number): string {
  return layout.aisles.find((a) => a.id === aisle)?.name ?? "";
}

/** The sign over an aisle, e.g. "E1". */
export function aisleCode(layout: StoreLayout, aisle: number): string {
  return layout.aisles.find((a) => a.id === aisle)?.code || String(aisle);
}

export function deptName(layout: StoreLayout, aisle: number): string {
  const dept = layout.aisles.find((a) => a.id === aisle)?.dept;
  return layout.departments.find((d) => d.id === dept)?.name ?? "";
}

/** "Electronics · Aisle E1" */
export function aislePlace(layout: StoreLayout, aisle: number): string {
  const d = deptName(layout, aisle);
  return `${d ? `${d} · ` : ""}Aisle ${aisleCode(layout, aisle)}`;
}

export function newId(prefix: string, taken: { id: string }[]): string {
  let i = taken.length + 1;
  while (taken.some((t) => t.id === `${prefix}${i}`)) i++;
  return `${prefix}${i}`;
}

export function productSlug(name: string, taken: Set<string>): string {
  const base = slug(name) || "item";
  let id = base;
  let i = 2;
  while (taken.has(id)) id = `${base}-${i++}`;
  return id;
}

/** Where a product sits: its shelf and its section number along the shelf (1-based). */
export interface ProductPlace {
  product: Product;
  shelf: Shelf;
  section: number;
  sections: number;
}

export function productPlaces(layout: StoreLayout): ProductPlace[] {
  const out: ProductPlace[] = [];
  for (const shelf of layout.shelves) {
    shelf.products.forEach((product, i) => out.push({ product, shelf, section: i + 1, sections: shelf.products.length }));
  }
  return out;
}
