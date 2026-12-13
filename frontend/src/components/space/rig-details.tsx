import { useRig } from "@/hooks/use-rig";
import { pauseReason, roleLabel } from "@/lib/space/rig";
import { CalibrationLink } from "./calibration-setup";
import type { SpaceState } from "@/types";

const num = (v: number, digits = 3) => v.toFixed(digits);

/** Advanced: the measured numbers behind the fixed rig. Setting it up happens on
 * its own page; this only shows what was saved. */
export function RigDetails({ state }: { state: SpaceState | null }) {
  const { environment, status, error } = useRig({ environment: state?.environment_id, poll: 5000 });
  const problem = error ? pauseReason(error, status) : null;
  return (
    <details className="border-t border-border py-3">
      <summary className="cursor-pointer py-1 text-sm font-medium">Calibration data</summary>
      <div className="mt-3 space-y-2 leading-relaxed wrap-anywhere text-muted">
        <p>
          Environment {environment} · {status ? `${status.cameras.length}/3 connected` : "—"} · board rounds{" "}
          {status?.rounds ?? "—"} · <CalibrationLink />
        </p>
        {problem && <p className="text-warning">{problem.text}</p>}
        {status?.cameras.map((c) => (
          <div key={c.device} className="border-t border-border pt-2">
            <p className="text-fg">
              {roleLabel(c.role)} · {c.device} · {c.size.join(" × ")}
            </p>
            {c.mismatch && <p className="text-warning">Capture settings changed since calibration.</p>}
            {c.lens ? (
              <p>
                {c.lens.estimated ? `Lens estimated (${c.lens.estimated === "board" ? "from the board" : "typical phone lens"})` : `Lens RMS ${num(c.lens.rms_px, 2)} px`} · f {num(c.lens.k[0][0], 0)}, {num(c.lens.k[1][1], 0)} px · c{" "}
                {num(c.lens.k[0][2], 1)}, {num(c.lens.k[1][2], 1)} px
                <br />
                Distortion [{c.lens.distortion.map((d) => num(d, 4)).join(", ")}]
              </p>
            ) : (
              <p>Lens not fitted ({c.samples} views)</p>
            )}
            {c.pose ? (
              <p>
                Board pose ≤ {num(c.pose.worst_px, 2)} px · board {c.pose.height} m
                <br />
                Position [{c.pose.c2w.slice(0, 3).map((r) => num(r[3])).join(", ")}] m
              </p>
            ) : (
              <p>Board pose not measured</p>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}
