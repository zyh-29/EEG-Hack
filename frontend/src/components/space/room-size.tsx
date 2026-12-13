"use client";

import { useState } from "react";
import { api } from "@/services/api";
import { cameraName } from "@/lib/place";
import { Button } from "@/components/ui/button";
import type { SpaceState } from "@/types";

/** Automatic mode, in Advanced: give the room its true size with one tape
 * measurement, the height of a camera's lens above the floor. Without it the
 * size comes from things like laptops and mugs, or is a guess. */
export function RoomSize({ state }: { state: SpaceState }) {
  const saved = state.camera_height ?? null;
  const placed = state.cameras.filter((c) => c.placed);
  const [device, setDevice] = useState(saved?.device_id ?? "");
  const [height, setHeight] = useState(saved ? String(saved.height_m) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const chosen = device || placed[0]?.device_id || "";
  const meters = Number(height);
  const valid = chosen !== "" && meters > 0.1 && meters <= 5;

  const send = async (deviceId: string | null, value: number | null) => {
    setBusy(true);
    setError("");
    try {
      await api.setCameraHeight(deviceId, value);
      if (value === null) setHeight("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the height");
    } finally {
      setBusy(false);
    }
  };

  const savedName = saved && cameraName(state.cameras.find((c) => c.device_id === saved.device_id) ?? {});
  return (
    <details className="border-t border-border py-3" open={!saved && state.scale_source !== "objects"}>
      <summary className="cursor-pointer py-1 text-sm font-medium">Room size</summary>
      <div className="mt-3 space-y-3 leading-relaxed text-muted">
        <p>
          {state.scale_source === "measured"
            ? `True size, from ${savedName}'s height of ${saved?.height_m} m.`
            : state.scale_source === "objects"
              ? `Estimated from ${state.scale_references} sightings of things with a known size.`
              : "A guess: nothing with a known size is in view."}{" "}
          Measure from the floor to one phone&apos;s lens with a tape for the true size. Keep that phone where it is, and
          let it see some of the floor.
        </p>
        {saved && state.scale_source !== "measured" && (
          <p className="text-warning">Waiting for {savedName} to be placed with the floor in view.</p>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            Camera
            <select
              value={chosen}
              onChange={(e) => setDevice(e.target.value)}
              className="rounded-lg border border-border bg-bg px-2 py-1.5 text-sm text-fg"
            >
              {placed.length === 0 && <option value="">No camera placed yet</option>}
              {state.cameras.map((c) => (
                <option key={c.device_id} value={c.device_id} disabled={!c.placed}>
                  {cameraName(c)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            Lens above floor (m)
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0.11"
              max="5"
              placeholder="1.20"
              value={height}
              onChange={(e) => setHeight(e.target.value)}
              className="w-24 rounded-lg border border-border bg-bg px-2 py-1.5 text-sm text-fg"
            />
          </label>
          <Button size="sm" variant="primary" disabled={!valid || busy} onClick={() => void send(chosen, meters)}>
            Use
          </Button>
          {saved && (
            <Button size="sm" disabled={busy} onClick={() => void send(null, null)}>
              Forget
            </Button>
          )}
        </div>
        {error && <p className="text-warning">{error}</p>}
      </div>
    </details>
  );
}
