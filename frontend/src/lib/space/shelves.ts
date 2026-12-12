import * as THREE from "three";
import { disposeTree } from "./models";
import type { SpaceShelf } from "@/types";

/** Same meaning as on the Inventory page: green, amber, red; gray = not measured. */
export function shelfColor(shelf: Pick<SpaceShelf, "status">): string {
  return { ok: "#4ade80", low: "#fbbf24", empty: "#f87171", none: "#8b8b96" }[shelf.status ?? "none"];
}

/** "Low · 20%" */
export function shelfStatus(shelf: Pick<SpaceShelf, "status" | "level">): string {
  if (!shelf.status) return "Not measured";
  const label = { ok: "In stock", low: "Low", empty: "Out of stock" }[shelf.status];
  return shelf.status === "empty" || shelf.level === null ? label : `${label} · ${shelf.level}%`;
}

interface Mark {
  data: SpaceShelf;
  root: THREE.Group;
  fill: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  edge: THREE.LineLoop<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  corners: THREE.Vector3[];
  label: HTMLAnchorElement;
}

/** Inventory shelves as panels in their stock color, standing where their camera sees them. */
export class ShelfPanels {
  readonly group = new THREE.Group();
  private marks = new Map<string, Mark>();

  constructor(private labels: HTMLElement) {}

  update(shelves: SpaceShelf[]): void {
    const present = new Set(shelves.map((s) => s.id));
    for (const [id, m] of this.marks) {
      if (present.has(id)) continue;
      this.group.remove(m.root);
      disposeTree(m.root);
      m.label.remove();
      this.marks.delete(id);
    }
    for (const s of shelves) {
      const m = this.marks.get(s.id) ?? this.add(s);
      m.data = s;
      const color = shelfColor(s);
      m.fill.material.color.set(color);
      m.edge.material.color.set(color);
      m.label.style.borderColor = color;
      m.label.style.color = color;
      m.label.textContent = `${s.product} · ${shelfStatus(s)}`;
    }
  }

  /** Eases toward the newest position; a low or empty shelf breathes so it is noticed. */
  animate(ease: (rate: number) => number, now: number): void {
    for (const m of this.marks.values()) {
      const at = m.fill.geometry.getAttribute("position") as THREE.BufferAttribute;
      m.corners.forEach((c, i) => {
        c.lerp(new THREE.Vector3(...m.data.corners[i]), ease(5));
        at.setXYZ(i, c.x, c.y, c.z);
      });
      at.needsUpdate = true;
      m.fill.geometry.computeBoundingSphere();
      const urgent = m.data.status === "low" || m.data.status === "empty";
      m.fill.material.opacity = urgent ? 0.36 + 0.12 * Math.sin(now / 450) : 0.24;
    }
  }

  /** `spot` turns a point into window coordinates, or null when it is out of view. */
  placeLabels(spot: (p: THREE.Vector3) => number[] | null, taken: [number, number, number, number][]): void {
    for (const m of this.marks.values()) {
      const at = spot(m.corners[0].clone().add(m.corners[1]).multiplyScalar(0.5));
      m.label.style.display = at ? "" : "none";
      if (!at) continue;
      const w = (m.label.textContent ?? "").length * 6.4 + 14;
      const [x, y] = [at[0] - w / 2, at[1] - 24];
      m.label.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      taken.push([x, y, w, 20]);
    }
  }

  private add(s: SpaceShelf): Mark {
    const corners = s.corners.map((c) => new THREE.Vector3(...c));
    const geometry = new THREE.BufferGeometry().setFromPoints(corners);
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    const fill = new THREE.Mesh(
      geometry,
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.24, side: THREE.DoubleSide, depthWrite: false }),
    );
    // Both share one geometry, so moving the corners moves the outline too.
    const outline = new THREE.BufferGeometry();
    outline.setAttribute("position", geometry.getAttribute("position"));
    const edge = new THREE.LineLoop(outline, new THREE.LineBasicMaterial());
    fill.frustumCulled = edge.frustumCulled = false;
    const root = new THREE.Group();
    root.add(fill, edge);
    this.group.add(root);

    const label = document.createElement("a");
    label.href = "/inventory";
    label.tabIndex = -1; // the same shelves are listed, focusable, in the panel
    label.className =
      "pointer-events-auto absolute top-0 left-0 rounded-md border bg-[rgba(15,15,18,0.8)] px-1.5 py-0.5 text-[11px] leading-tight whitespace-nowrap backdrop-blur-sm";
    this.labels.append(label);
    const mark: Mark = { data: s, root, fill, edge, corners, label };
    this.marks.set(s.id, mark);
    return mark;
  }
}
