import type { AngleOption } from "../shared/angles";
import { CAMERAS } from "./house";
import { PEOPLE } from "./sim";

/** What the extra 3D views can show, for the floors on screen. */
export function angleOptions(view: "1" | "2" | "both"): AngleOption[] {
  return [
    { value: "dollhouse", label: "Dollhouse", group: "House" },
    { value: "top", label: "Top-down", group: "House" },
    { value: "front", label: "Front", group: "House" },
    { value: "back", label: "Back", group: "House" },
    { value: "left", label: "Left side", group: "House" },
    { value: "right", label: "Right side", group: "House" },
    ...CAMERAS.filter((c) => view === "both" || view === String(c.floor)).map((c) => ({ value: `cam:${c.id}`, label: c.name, group: "Cameras" })),
    ...PEOPLE.map((p) => ({ value: `person:${p.id}`, label: `Follow ${p.name}`, group: "Follow" })),
  ];
}

export const DEFAULT_ANGLES = ["cam:cam-living", "top", "cam:cam-kitchen"];

/** Shown in place of a camera whose floor is hidden. */
export const FALLBACK_ANGLES = ["front", "top", "right"];
