import type { Layers } from "@/lib/space/scene";
import type { SpaceState } from "@/types";

const yes = (v?: boolean) => v == null ? "—" : v ? "yes" : "no";
const vec = (v?: number[] | null) => v?.map(x => x.toFixed(3)).join(", ") ?? "—";

export function Diagnostics({ state: s, layers, onChange }: {
  state: SpaceState; layers: Layers; onChange: (v: Layers) => void;
}) {
  return (
    <details className="absolute right-4 bottom-4 z-10 max-h-[60%] max-w-[calc(100%-2rem)] overflow-auto rounded-lg border border-border bg-surface/95 p-3 text-xs shadow-xl">
      <summary className="sticky top-0 cursor-pointer bg-surface py-1 font-medium">Diagnostics</summary>
      <div className="mt-3 w-80 max-w-full space-y-2 leading-relaxed wrap-anywhere text-muted">
        <div className="grid grid-cols-3 gap-2">
          {(Object.keys(layers) as (keyof Layers)[]).map(k => (
            <label key={k} className="flex items-center gap-1 capitalize">
              <input type="checkbox" checked={layers[k]} onChange={() => onChange({ ...layers, [k]: !layers[k] })} />
              {k}
            </label>
          ))}
        </div>
        <p>{s.mode ?? "—"} · {s.placed_count ?? "—"} placed · {s.keyframes ?? "—"} keyframes<br/>
          Map {s.map_ms ?? "—"} ms · Round {s.update_ms ?? "—"} ms<br/>
          Scale {s.scale_factor?.toPrecision(5) ?? "—"} · {s.scale_factor == null ? "—" : s.scale_source} {s.scale_objects?.join(", ")}<br/>
          Up in map [{vec(s.world_up)}] · Floor in map {s.floor_level?.toFixed(3) ?? "—"}<br/>
          Scanned supports (m) {s.supports?.map(t => t.size[1]).join(", ") || "—"}
        </p>
        {s.cameras.map(c => (
          <div key={c.device_id} className="border-t border-border pt-2">
            <p className="text-fg">{c.name} · {c.device_id}</p>
            {c.environment_id ?? "—"} / {c.camera_role ?? "—"} · {c.calibration ?? "—"}<br/>
            Online {yes(c.online)} · Receiving {yes(c.receiving)} · Placed {yes(c.placed)}<br/>
            Mesh {c.triangles ?? "—"} triangles · Tracking {yes(c.tracking)}<br/>
            {c.resolution?.join(" × ") ?? "—"} · Server #{c.sequence ?? "—"} · Capture #{c.frame_sequence ?? "—"}<br/>
            Captured {c.captured_at ?? "—"} · Received {c.age_s ?? "—"} s ago<br/>
            Matches {c.matched_with.join(", ") || "—"} · Alignment {c.alignment_error == null ? "—" : (100*c.alignment_error).toFixed(2)+"%"}<br/>
            {s.mode === "fixed" && <p>Pose {c.pose_error_px?.toFixed(2) ?? "—"} px · Depth scale {c.depth_scale?.toPrecision(4) ?? "—"}<br/>
              Relative MAD {c.scale_mad?.toFixed(3) ?? "—"} · Δ scale {c.scale_change?.toFixed(3) ?? "—"} · Cross-view error {c.cross_error?.toFixed(3) ?? "—"}</p>}
            Position (m) [{vec(c.position)}]<br/>
            Right [{vec(c.right)}] · Up [{vec(c.up)}] · Forward [{vec(c.forward)}]
          </div>
        ))}
        <p>— unavailable. Frames and tracking refer to the last solve. Mesh counts refer to the published map.</p>
      </div>
    </details>
  );
}
