import { useState } from "react";
import Link from "next/link";
import { api } from "@/services/api";
import { Button } from "@/components/ui/button";
import type { RigAction, RigStatus, SpaceState } from "@/types";

export function RigSetup({ state }: { state: SpaceState | null }) {
  const [selected, setEnvironment] = useState<string | null>(null);
  const environment = selected ?? state?.environment_id ?? "demo";
  const [data, setData] = useState<RigStatus | null>(null);
  const [table, setTable] = useState(false);
  const [height, setHeight] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const meters = table ? Number(height) : 0;
  const ready = data?.cameras.length === 3 && data.cameras.every(c => c.lens);

  async function run(action: RigAction, device?: string) {
    setBusy(true);
    setError("");
    try {
      const next = await api.rig(action, environment, action === "pose" || action === "start" ? meters : 0, device);
      setData(next);
      const savedHeight = next.cameras.find(c => c.pose)?.pose?.height;
      if (action === "status" && savedHeight != null) {
        setTable(savedHeight > 0);
        setHeight(String(savedHeight));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Calibration failed");
      setData(await api.rig("status", environment, 0).catch(() => null));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="absolute right-4 bottom-20 z-10 max-h-[70%] max-w-[calc(100%-2rem)] overflow-auto rounded-lg border border-border bg-surface p-3 text-xs shadow-xl open:z-20">
      <summary className="sticky top-0 cursor-pointer bg-surface py-1 font-medium">{state?.mode === "fixed" ? "Fixed rig · " + state.environment_id : "Automatic / Handheld · Fixed rig setup"}</summary>
      <fieldset disabled={busy} className="mt-3 w-80 max-w-full min-w-0 space-y-3 leading-relaxed text-muted">
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => run("handheld")} disabled={state?.mode !== "fixed"}>Automatic / Handheld</Button>
          <span className="self-center font-semibold text-fg">Fixed rig setup</span>
        </div>
        <p>Switching modes resets the live model for this account.</p>
        {error && <p role="alert" className="text-warning">{error}</p>}
        <h2 className="font-semibold text-fg">1 · Connect three cameras</h2>
        <p>Open <Link className="underline" href="/station">Station</Link> on each phone. Enable Fixed rig, assign A, B and C, then start watching.</p>
        <label className="block">Environment
          <input value={environment} maxLength={64} className="ml-2 w-36 rounded border border-border bg-bg p-1"
            onChange={e => { setEnvironment(e.target.value); setData(null); }} />
        </label>
        <Button size="sm" onClick={() => run("status")}>Check cameras {data && ` · ${data.cameras.length}/3`}</Button>
        {data && <>
          <h2 className="font-semibold text-fg">2 · Calibrate each lens</h2>
          <p>Hold ChArUco still for 2 seconds per view. Capture 12+ views per phone. Vary distance, tilt both axes and cover the edges.</p>
          {data.cameras.map(c => (
            <section key={c.device} className="space-y-1 rounded-lg border border-border p-2">
              <p className="wrap-anywhere text-fg">{c.role} · {c.device} · {c.size.join(" × ")}</p>
              {c.mismatch && <p className="text-warning">Settings changed. Reset and recalibrate.</p>}
              {c.lens ? <p>Lens RMS {c.lens.rms_px.toFixed(2)} px · f {c.lens.k[0][0].toFixed(0)}, {c.lens.k[1][1].toFixed(0)} px</p>
                : <Button size="sm" onClick={() => run("lens", c.device)}>Capture {c.samples}/12</Button>}
              <button className="ml-2 underline" onClick={() => run("reset_lens", c.device)}>Reset lens draft</button>
              {c.pose && <p>Pose ≤ {c.pose.worst_px.toFixed(2)} px · Board {c.pose.height} m<br/>
                XYZ {c.pose.c2w.slice(0, 3).map(r => r[3].toFixed(3)).join(", ")} m</p>}
            </section>
          ))}
          <h2 className="font-semibold text-fg">3 · Validate the shared board</h2>
          <p>Mount phones above one horizontal ArUco board. Keep it still and visible in all three views. Capture three rounds at least 2 seconds apart.</p>
          <select aria-label="Board placement" className="rounded border border-border bg-bg p-1" value={table ? "table" : "floor"}
            onChange={e => setTable(e.target.value === "table")}>
            <option value="floor">Floor · 0 m</option><option value="table">Table</option>
          </select>
          {table && <label> Height (m) <input type="number" step="0.001" min="0.001" max="2.5" className="w-20 rounded border border-border bg-bg p-1"
            value={height} onChange={e => setHeight(e.target.value)} /></label>}
          <div><Button size="sm" disabled={!ready || (table && !(meters > 0 && meters <= 2.5))}
            onClick={() => run("pose")}>Capture all · {data.rounds}/3</Button></div>
          <p>Keep the board visible. Depth is experimental away from it. If a camera moves, repeat step 3.</p>
          <Button size="sm" variant="primary" disabled={!ready || !data.cameras.every(c => c.pose?.height === meters) || (table && meters <= 0)}
            onClick={() => run("start")}>Start fixed reconstruction</Button>
        </>}
        {data?.cameras.some(c => c.pose && c.pose.height !== meters) && <p className="text-warning">Height changed. Repeat step 3.</p>}
        <p role="status" className="text-warning">{busy ? "Checking frames…" : error}</p>
      </fieldset>
    </details>
  );
}
