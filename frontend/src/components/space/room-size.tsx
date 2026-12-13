"use client";

import { useState } from "react";
import { api } from "@/services/api";
import { cameraName } from "@/lib/place";
import { Button } from "@/components/ui/button";
import { rememberHeight } from "@/hooks/use-camera-heights";
import type { SpaceCamera, SpaceState } from "@/types";

/** Automatic mode, in Advanced: give the room its true size from how high the
 * phones' lenses are above the floor. Each phone shows the height the model
 * currently gives it, a quick check by eye; enter a tape-measured (or well
 * estimated) height for one or more of them. With several, the median counts,
 * so one wrong number can't skew the room. */
export function RoomSize({ state }: { state: SpaceState }) {
  const measured = new Map((state.camera_heights ?? []).map((h) => [h.device_id, h.height_m]));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const cameras = state.cameras.filter((c) => c.placed || measured.has(c.device_id));

  const send = async (deviceId: string | null, value: number | null) => {
    setBusy(true);
    setError("");
    try {
      await api.setCameraHeight(deviceId, value);
      rememberHeight(deviceId, value); // the backend forgets them when it restarts
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the height");
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="border-t border-border py-3" open={measured.size === 0 && state.scale_source !== "objects"}>
      <summary className="cursor-pointer py-1 text-sm font-medium">Room size</summary>
      <div className="mt-3 space-y-3 leading-relaxed text-muted">
        <p>
          {state.scale_source === "measured"
            ? `True size, from ${measured.size === 1 ? "one camera's height" : `the median of ${measured.size} camera heights`}.`
            : state.scale_source === "objects"
              ? `Estimated from ${state.scale_references} sightings of things with a known size.`
              : "A guess: each phone is taken to be about 1.3 m above the floor."}{" "}
          Each phone below shows the height the model gives it now. If one looks wrong, enter its real height (floor to
          lens, a tape or a good estimate). Phones with a height should stay put and see some of the floor. This browser
          remembers the heights and sends them again after a restart.
        </p>
        {measured.size > 0 && state.scale_source !== "measured" && (
          <p className="text-warning">Waiting for a phone with a height to be placed with the floor in view.</p>
        )}
        {cameras.length === 0 ? (
          <p>No camera is placed yet.</p>
        ) : (
          <ul className="space-y-2">
            {cameras.map((c) => (
              <CameraRow
                key={c.device_id}
                camera={c}
                saved={measured.get(c.device_id) ?? null}
                busy={busy}
                onUse={(value) => void send(c.device_id, value)}
              />
            ))}
          </ul>
        )}
        {measured.size > 1 && (
          <Button size="sm" disabled={busy} onClick={() => void send(null, null)}>
            Forget all heights
          </Button>
        )}
        {error && <p className="text-warning">{error}</p>}
      </div>
    </details>
  );
}

function CameraRow({
  camera,
  saved,
  busy,
  onUse,
}: {
  camera: SpaceCamera;
  saved: number | null;
  busy: boolean;
  onUse: (value: number | null) => void;
}) {
  const [height, setHeight] = useState(saved === null ? "" : String(saved));
  const meters = Number(height);
  const valid = meters > 0.1 && meters <= 5;
  // Positions are in the space's frame: the floor is at y = 0.
  const shown = camera.placed && camera.position ? camera.position[1] : null;
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-xl bg-fill px-3 py-2">
      <span className="min-w-24 font-medium text-fg">{cameraName(camera)}</span>
      <span className="text-xs">{shown === null ? "not placed" : `now ${shown.toFixed(2)} m`}</span>
      <input
        type="number"
        inputMode="decimal"
        step="0.01"
        min="0.11"
        max="5"
        placeholder="1.20"
        aria-label={`Height of ${cameraName(camera)} above the floor, in metres`}
        value={height}
        onChange={(e) => setHeight(e.target.value)}
        className="ml-auto w-20 rounded-lg border border-border bg-bg px-2 py-1 text-sm text-fg"
      />
      <span className="text-xs">m</span>
      <Button size="sm" variant="primary" disabled={!valid || busy || meters === saved} onClick={() => onUse(meters)}>
        Use
      </Button>
      {saved !== null && (
        <Button
          size="sm"
          disabled={busy}
          onClick={() => {
            setHeight("");
            onUse(null);
          }}
        >
          Forget
        </Button>
      )}
    </li>
  );
}
