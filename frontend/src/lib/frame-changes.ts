import { describePlace } from "@/lib/place";
import type { ChangeEvent, Frame } from "@/types";

export interface FrameChanges {
  /** "baseline" | "change" for watch-mode frames, null for manual captures. */
  trigger: "baseline" | "change" | null;
  changes: ChangeEvent[];
  peopleBlurred: number;
}

function isChange(value: unknown): value is ChangeEvent {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.object_name === "string" && ["appeared", "moved", "disappeared"].includes(String(v.kind));
}

/** Reads the change summary the watch pipeline stores in frame metadata. */
export function frameChanges(frame: Frame): FrameChanges {
  const m = frame.metadata ?? {};
  const list = (key: string) => (Array.isArray(m[key]) ? (m[key] as unknown[]).filter(isChange) : []);
  const trigger = m.trigger === "baseline" || m.trigger === "change" ? m.trigger : null;
  const blurred = typeof m.people_blurred === "number" ? m.people_blurred : 0;
  return { trigger, changes: [...list("changes"), ...list("disappeared")], peopleBlurred: blurred };
}

export function changeSummary(change: ChangeEvent): string {
  const now = describePlace(change.location);
  const before = describePlace(change.previous_location);
  if (change.kind === "moved") return `${before ?? "?"} \u2192 ${now ?? "?"}`;
  if (change.kind === "disappeared") return `Was: ${before ?? "in view"}`;
  return now ?? "";
}
