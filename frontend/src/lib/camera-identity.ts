/**
 * Each browser that acts as a camera gets a stable ID (stored in this
 * browser only), so several phones can watch at once and the backend keeps
 * their scenes apart. Name and location are just labels for the Cameras page
 * and for answers ("Kitchen counter · left side of the frame").
 */
import type { CameraRole } from "@/types";

export type Facing = "environment" | "user";

export interface CameraIdentity {
  id: string;
  name: string;
  location: string;
  facing: Facing;
  environmentId: string;
  cameraRole: CameraRole | "";
  calibrationRef: string;
  fixedRig?: boolean;
}

const KEY = "recall.camera";
const ARMED_KEY = "recall.station.armed";

function randomId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return `cam-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export function loadIdentity(): CameraIdentity {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const v = JSON.parse(raw) as Partial<CameraIdentity>;
      if (v.id && /^[A-Za-z0-9_-]{1,64}$/.test(v.id)) {
        return {
          id: v.id,
          name: v.name ?? "",
          location: v.location ?? "",
          environmentId: v.environmentId ?? "demo",
          cameraRole: v.cameraRole ?? "",
          fixedRig: v.fixedRig === true,
          calibrationRef: v.calibrationRef ?? "",
          facing: v.facing === "user" ? "user" : "environment",
        };
      }
    }
  } catch {
    // fall through to a fresh identity
  }
  const fresh: CameraIdentity = { id: randomId(), name: "", location: "", facing: "environment",
    environmentId: "demo", cameraRole: "", calibrationRef: "" };
  saveIdentity(fresh);
  return fresh;
}

export function saveIdentity(identity: CameraIdentity): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(identity));
  } catch {
    // private mode: the ID just won't persist across reloads
  }
}

/** Remembers that this device was left running as a camera, to offer "Resume" after a reload. */
export function setArmed(armed: boolean): void {
  try {
    if (armed) localStorage.setItem(ARMED_KEY, "1");
    else localStorage.removeItem(ARMED_KEY);
  } catch {
    // ignore
  }
}

export function isArmed(): boolean {
  try {
    return localStorage.getItem(ARMED_KEY) === "1";
  } catch {
    return false;
  }
}
