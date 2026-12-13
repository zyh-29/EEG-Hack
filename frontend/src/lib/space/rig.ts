import type { RigStatus } from "@/types";

/** The three fixed phones, in the order the setup and status show them. */
export const RIG_ROLES = ["camera_a", "camera_b", "camera_c"] as const;
export const LENS_VIEWS = 12; // views the backend needs before it fits a lens
export const BOARD_ROUNDS = 3; // shared-board captures the backend needs
/** Past this the 12 cm markers are too small to find reliably (simulated at 1080p). */
export const MAX_BOARD_DISTANCE_M = 3;

const ENV_KEY = "recall.rig.environment";
const BOARD_KEY = "recall.rig.boardSide";
/** Marker side of the printed A3 GridBoard, in metres. */
export const PRINTED_SIDE_M = 0.12;
/** A board on a tablet screen is about half as big, so it is found from about this far. */
export const MAX_SCREEN_DISTANCE_M = 2;

/** The board in use: null = the A3 print, otherwise the marker side (m) a tablet shows. */
export function loadBoardSide(): number | null {
  try {
    const v = Number(localStorage.getItem(BOARD_KEY));
    return v > 0 ? v : null;
  } catch {
    return null;
  }
}

export function saveBoardSide(side: number | null) {
  try {
    if (side) localStorage.setItem(BOARD_KEY, String(side));
    else localStorage.removeItem(BOARD_KEY);
  } catch {
    // private mode: the choice just isn't remembered
  }
}

export const roleLabel = (role: string) =>
  role.startsWith("camera_") ? `Camera ${role.slice(7).toUpperCase()}` : role;

/** Where one camera stands in the setup. */
export type RigStep = "offline" | "changed" | "lens" | "board" | "ready";

export interface RigCamera {
  role: string;
  label: string;
  device: string | null;
  step: RigStep;
  samples: number;
  /** The lens was estimated from the GridBoard, not fitted from ChArUco views. */
  estimated: boolean;
}

/** One entry per role, connected or not. */
export function rigCameras(status: RigStatus | null): RigCamera[] {
  return RIG_ROLES.map((role) => {
    const c = status?.cameras.find((x) => x.role === role);
    if (!c) return { role, label: roleLabel(role), device: null, step: "offline", samples: 0, estimated: false };
    const step: RigStep = c.mismatch ? "changed" : !c.lens ? "lens" : !c.pose ? "board" : "ready";
    return { role, label: roleLabel(role), device: c.device, step, samples: c.samples, estimated: !!c.lens?.estimated };
  });
}

export function stepText(c: RigCamera): string {
  switch (c.step) {
    case "offline":
      return "Not connected";
    case "changed":
      return "Settings changed, recalibrate";
    case "lens":
      return `Lens ${Math.min(c.samples, LENS_VIEWS)}/${LENS_VIEWS}`;
    case "board":
      return "Board needed";
    case "ready":
      return "Calibrated";
  }
}

/** All three lenses and the shared board are saved: fixed mode can start. */
export const rigReady = (status: RigStatus | null) => rigCameras(status).every((c) => c.step === "ready");

/** The board height the saved rig was measured at (0 = floor). */
export const savedHeight = (status: RigStatus | null) => status?.cameras.find((c) => c.pose)?.pose?.height ?? null;

/** Why fixed mode is not updating: the backend's message names cameras by device
 * id ("<id>: GridBoard not detected…", "<a> / <b>: cross-view…"); name them by role. */
export function pauseReason(message: string, status: RigStatus | null): { cameras: string[]; text: string } {
  const colon = message.indexOf(": ");
  if (colon > 0) {
    const named = message
      .slice(0, colon)
      .split(" / ")
      .map((id) => {
        const c = status?.cameras.find((x) => x.device === id.trim() || x.role === id.trim());
        return c ? roleLabel(c.role) : null;
      });
    if (named.length && named.every((n) => n !== null)) {
      return { cameras: named as string[], text: message.slice(colon + 2) };
    }
  }
  return { cameras: [], text: message };
}

/** Cameras sitting a little off their calibration. Not a pause: the model keeps
 * using the calibrated pose until a shift of over 20 cm or 6° holds for three rounds.
 * The backend appends "… calibration kept" to a camera's calibration text. */
export function driftNotes(cameras: { camera_role?: string | null; calibration?: string | null }[]): string[] {
  return cameras.flatMap((c) => {
    const note = c.calibration?.split(" · ").find((part) => part.endsWith("calibration kept"));
    if (!note) return [];
    const label = c.camera_role ? roleLabel(c.camera_role) : "A camera";
    return [`${label} ${note.replace(", calibration kept", "")}, still using its calibration`];
  });
}

export function loadEnvironment(fallback = "demo"): string {
  try {
    return localStorage.getItem(ENV_KEY) || fallback;
  } catch {
    return fallback;
  }
}

export function saveEnvironment(id: string): void {
  try {
    localStorage.setItem(ENV_KEY, id);
  } catch {
    // private mode: the field just starts at the default next time
  }
}
