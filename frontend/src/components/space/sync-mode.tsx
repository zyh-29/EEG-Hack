import type { SyncMode } from "@/types";

export function SyncChoice({ value, change }: { value: SyncMode; change: (mode: SyncMode) => void }) {
  return <label className="grid gap-1 text-xs text-muted">
    Frame synchronization
    <select className="h-10 rounded-lg bg-fill px-2 text-fg" value={value}
      onChange={e => change(e.target.value as SyncMode)}>
      <option value="best">Best effort · static scenes</option>
      <option value="synchronized">Synchronized · measured clocks</option>
      <option value="strict">Strict · three-camera benchmark</option>
    </select>
    Strict includes clock uncertainty. Insufficient timing pauses the map.
  </label>;
}
