import type { Frame } from "@/types";
import { dayKey } from "./journey";

const MOMENT_MS = 5 * 60_000; // pictures from one camera this close together are one moment

export interface MemoryDay {
  day: string;
  /** Each moment's pictures, newest first. */
  moments: Frame[][];
}

const device = (f: Frame) => f.metadata?.device_id ?? null;
const at = (f: Frame) => new Date(f.captured_at).getTime();

/** Pictures (newest first) by day, with near-identical ones in a row put together. */
export function groupMemories(frames: Frame[]): MemoryDay[] {
  const days: MemoryDay[] = [];
  for (const frame of frames) {
    const day = dayKey(frame.captured_at);
    let current = days.at(-1);
    if (current?.day !== day) days.push((current = { day, moments: [] }));
    const moment = current.moments.at(-1);
    // Measured from the moment's newest picture, so a busy camera can't make one endless moment.
    const same = moment && device(moment[0]) && device(moment[0]) === device(frame) && at(moment[0]) - at(frame) <= MOMENT_MS;
    if (same) moment.push(frame);
    else current.moments.push([frame]);
  }
  return days;
}
