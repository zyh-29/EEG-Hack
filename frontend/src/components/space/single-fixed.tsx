"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Maximize, ScanLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRig } from "@/hooks/use-rig";
import { LENS_VIEWS, roleLabel } from "@/lib/space/rig";
import { api } from "@/services/api";
import { SingleSurface } from "./single-surface";

const ENV = "solo";
const poses = [
  "Face the screen straight on", "Shoot from the left", "Shoot from the right",
  "Tilt down from above", "Tilt up from below", "Move closer, keeping all four corners",
  "Place the board at top left", "Place the board at top right",
  "Place the board at bottom left", "Place the board at bottom right",
  "Shoot diagonally from upper left", "Shoot diagonally from lower right",
];

export function SingleFixed() {
  const { status, run, busy, error } = useRig({ environment: ENV, poll: 1500 });
  const camera = status?.cameras.length === 1 ? status.cameras[0] : undefined;
  const device = camera?.device;
  const revision = status?.revision;
  const lens = camera?.lens;
  const ready = !!lens && !camera?.mismatch;
  const board = useRef<HTMLDivElement>(null);
  const [surface, setSurface] = useState<{ data: ArrayBuffer; received: string | null }>();
  const [problem, setProblem] = useState("");
  const [live, setLive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [shot, setShot] = useState(0);
  const [source, setSource] = useState<string>();
  const active = !!device && device === source && ready;

  useEffect(() => {
    if (!shot || !device || !active || revision == null) return;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function build(id: string, rev: number) {
      if (ctrl.signal.aborted) return;
      if (live && document.hidden) {
        timer = setTimeout(() => void build(id, rev), 2000);
        return;
      }
      setLoading(true);
      try {
        const next = await api.singleSurface(ENV, id, rev, ctrl.signal);
        if (ctrl.signal.aborted) return;
        setSurface(next);
        setProblem("");
        if (live) timer = setTimeout(() => void build(id, rev), 2500);
        else setShot(0);
      } catch (e) {
        if (!ctrl.signal.aborted) setProblem(e instanceof Error ? e.message : "Reconstruction failed.");
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }
    void build(device, revision);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [device, active, revision, shot, live]);

  function start(continuous: boolean) {
    setProblem("");
    setSource(device);
    setLive(continuous);
    setShot(s => s + 1);
  }

  function pause() {
    setLive(false);
    setShot(0);
    setLoading(false);
  }
  async function capture() {
    if (!device || busy || ready || camera?.mismatch) return;
    const next = await run("lens", { device });
    if (next?.cameras.some(c => c.lens) && document.fullscreenElement) await document.exitFullscreen();
  }
  const count = camera?.samples ?? 0;
  const connection = !status ? "Checking Station…" : status.cameras.length > 1
    ? "Use only one Station in solo." : !camera ? "Waiting for a fresh frame from solo…"
    : roleLabel(camera.role) + " · " + camera.size.join(" × ");
  const issue = status?.draft_error || (camera?.mismatch ? "Restore the original orientation, lens and role or recalibrate." : error);
  return <div className="mx-auto max-w-6xl space-y-4">
    <Link className="text-sm text-accent" href="/space">← 3D space</Link>
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold tracking-tight">Single fixed camera</h1>
      <span className="rounded-full bg-fill px-3 py-1.5 text-sm">{connection}</span>
    </header>
    {!ready && !surface && <p className="text-sm text-muted">
      On your phone open <Link href="/station" className="text-accent">Station</Link> → Advanced.
      Set Environment ID to <b className="text-fg">solo</b>, choose camera_a, check Part of a fixed rig and start watching.
      Stay in landscape. Keep the entire board in focus and hold still for two seconds before each capture.
    </p>}
    {!ready && (!surface || !!camera) && !status?.draft_error && <div ref={board} className="flex flex-col items-center gap-2 rounded-2xl bg-white p-4 text-black fullscreen:justify-center fullscreen:rounded-none">
      <div className="flex w-full flex-wrap items-center justify-center gap-3 text-sm">
        <b>{count} / {LENS_VIEWS}</b>
        <span>{camera ? poses[count] ?? "Vary the tilt and distance" : connection}</span>
        <Button variant="primary" size="sm" icon={<ScanLine size={16} />} disabled={!device || camera?.mismatch}
          loading={busy} onClick={() => void capture()}>Capture</Button>
        <button className="p-2" aria-label="Toggle fullscreen" onClick={() => {
          if (document.fullscreenElement) void document.exitFullscreen();
          else void board.current?.requestFullscreen?.();
        }}><Maximize size={18}/></button>
      </div>
      {issue && <p className="text-sm text-red-700" role="alert">{issue}</p>}
      <Image src="/single-charuco.png" alt="8 by 5 ChArUco calibration board" unoptimized
        width={2208} height={1380} className="h-auto max-h-[calc(100dvh-150px)] w-full object-contain p-2" />
    </div>}
    {status?.draft_error && <div role="alert">{status.draft_error}
      <Button onClick={() => { if (confirm("Discard the expired solo draft?")) void run("discard"); }}>Discard expired draft</Button>
    </div>}
    {ready && <div className="space-y-3 rounded-2xl bg-fill p-4">
      <p className="text-sm font-medium">Lens calibrated · {lens.rms_px.toFixed(2)} px RMS</p>
      <p className="text-sm">Mount your phone facing the scene. Keep it still. The screen board is no longer needed.</p>
      <div className="flex flex-wrap gap-2">
        {live ? <Button onClick={pause}>Pause updates</Button> : <>
          <Button loading={loading && active} variant="primary" onClick={() => start(false)}>
            {surface ? "Refresh 3D" : "Build 3D"}</Button>
          <Button disabled={loading && active} onClick={() => start(true)}>Live updates</Button>
        </>}
      </div>
    </div>}
    {surface && !active && <p className="text-warning">Updates paused. Showing the last surface from the previous camera frame.</p>}
    {!ready && live && <Button onClick={pause}>Stop waiting for Station</Button>}
    {problem && <p role="alert" className="text-danger">{problem} {surface && "Showing the last successful view."}
      {live && <Button onClick={() => setShot(s => s + 1)}>Retry</Button>}</p>}
    {surface && <>
      <SingleSurface data={surface.data} />
      <p className="text-sm text-muted">Last frame {surface.received && new Date(surface.received).toLocaleTimeString()} · Drag to orbit · Scroll or pinch to zoom</p>
    </>}
    <p className="text-sm text-muted">Estimated depth in camera coordinates. Only visible surfaces are reconstructed.
      Each update replaces the previous mesh. No metric measurements or hidden sides.</p>
    {device && (count > 0 || camera?.mismatch) && <Button variant="ghost" size="sm" disabled={busy || loading || live}
      onClick={() => {
        if (!confirm("Reset this phone’s solo lens and its captures?")) return;
        pause(); setSurface(undefined); setProblem(""); void run("reset_lens", { device });
      }}>Recalibrate this lens</Button>}
  </div>;
}
