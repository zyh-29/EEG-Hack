"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Box, Eye, Link2, List, RotateCcw, Search, SlidersHorizontal, Smartphone, Unlink, X } from "lucide-react";
import { RigDetails } from "./rig-details";
import { CalibrationLink } from "./calibration-setup";
import { Benchmark } from "./benchmark";
import { Diagnostics } from "./diagnostics";
import { RoomSize } from "./room-size";
import { useSpace } from "@/hooks/use-space";
import { SyncChoice } from "./sync-mode";
import { useRig } from "@/hooks/use-rig";
import { api } from "@/services/api";
import { cn } from "@/lib/cn";
import { titleCase } from "@/lib/format";
import { driftNotes, pauseReason, rigCameras, rigReady, savedHeight, stepText } from "@/lib/space/rig";
import { cameraName } from "@/lib/place";
import { CAMERA_COLORS, defaultLayers, SpaceScene, type SurfaceStyle, type Viewpoint } from "@/lib/space/scene";
import { useAppMode } from "@/hooks/use-app-mode";
import { shelfColor, shelfStatus } from "@/lib/space/shelves";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { StatusDot, type DotTone } from "@/components/ui/status-dot";
import { useRestoredHeights } from "@/hooks/use-camera-heights";
import type { RigStatus, SpaceCamera, SpaceCoverage, SpaceObject, SpaceShelf, SpaceState, Vec3 } from "@/types";

type Mode = "automatic" | "fixed";
const MODES: { value: Mode; label: string }[] = [
  { value: "automatic", label: "Automatic" },
  { value: "fixed", label: "Fixed cameras" },
];

const STYLES: { value: SurfaceStyle; label: string }[] = [
  { value: "model", label: "Model" },
  { value: "scan", label: "Scan" },
];

const MOVED = 0.25; // m; smaller shifts are the model settling
const WELL_SCANNED = 0.9; // the scan hint goes away from here on

/** The object a search asked for: the one in view now, else the one seen last. */
function findObject(objects: SpaceObject[], name: string, camera: string | null): SpaceObject | null {
  const wanted = name.trim().toLowerCase();
  const rank = (o: SpaceObject) => (camera && o.cameras.includes(camera) ? 2 : o.visible ? 1 : 0);
  const matches = objects.filter((o) => o.kind !== "person" && o.name.toLowerCase() === wanted);
  return matches.sort((a, b) => rank(b) - rank(a) || a.seconds_since_seen - b.seconds_since_seen || a.id - b.id)[0] ?? null;
}

/** "On a table", "In someone's hand"... */
function standsOn(o: SpaceObject): string {
  if (!o.on) return "";
  if (o.on === "hand") return "In someone’s hand";
  if (o.on === "floor" || o.on === "wall") return `On the ${o.on}`;
  if (o.on === "bookshelf") return "On a bookshelf";
  return `On a ${o.on}`;
}

export function SpaceView() {
  const router = useRouter();
  const params = useSearchParams();
  const find = params.get("find");
  const findCamera = params.get("camera");
  const flown = useRef<{ find: string; id: number; position: Vec3; released: boolean } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<SpaceScene | null>(null);
  const [layers, setLayers] = useState(defaultLayers);
  const [advanced, setAdvanced] = useState(false); // calibration and diagnostics
  const [unsupported, setUnsupported] = useState(false);
  const [style, setStyle] = useState<SurfaceStyle>("model");
  const [viewpoint, setViewpoint] = useState<Viewpoint>("orbit");
  const [selected, setSelected] = useState<number | null>(null);
  const [listing, setListing] = useState(false); // phones: the list is a sheet
  const [asking, setAsking] = useState<Mode | null>(null); // a mode switch waiting for confirmation

  const onSurface = useCallback((data: ArrayBuffer) => scene.current?.setSurface(data), []);
  const { state: live, error, reset } = useSpace(onSurface);
  useRestoredHeights(live);
  const { mode: account } = useAppMode();
  // Shelves belong to Inventory, which only a business has.
  const state = useMemo(() => (live && account === "home" ? { ...live, shelves: [] } : live), [live, account]);
  const names = useMemo(() => new Map((state?.cameras ?? []).map((c) => [c.device_id, cameraName(c)])), [state?.cameras]);
  const mode: Mode = state?.mode === "fixed" ? "fixed" : "automatic";
  // The rig's own status names the cameras by role and says why a fixed model paused.
  const rig = useRig({ environment: state?.environment_id, poll: mode === "fixed" || asking === "fixed" ? 5000 : 0 });

  useEffect(() => {
    if (!host.current) return;
    try {
      scene.current = new SpaceScene(host.current);
    } catch {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- only known after trying WebGL
      setUnsupported(true);
      return;
    }
    scene.current.onSelect = setSelected;
    scene.current.loadPaint = api.spacePaint;
    scene.current.onSteer = () => {
      if (flown.current) flown.current.released = true;
    };
    return () => {
      scene.current?.dispose();
      scene.current = null;
    };
  }, []);

  useEffect(() => {
    if (state) scene.current?.update(state, names);
  }, [state, names]);
  useEffect(() => { if (state) scene.current?.setLayers(layers, state); }, [state, layers]);
  useEffect(() => scene.current?.setStyle(style), [style]);
  useEffect(() => scene.current?.setSelected(selected), [selected]);

  // Scanning advice is for someone walking around with the camera, not for a fixed one.
  const [walked, setWalked] = useState(false);
  if (!walked && state?.cameras.some((c) => c.placed && c.moving)) setWalked(true);

  const placed = state?.cameras.filter((c) => c.placed) ?? [];
  // Looking through a camera that went away: fall back to the free view.
  const activeView = viewpoint === "orbit" || viewpoint === "top" || names.has(viewpoint) ? viewpoint : "orbit";
  useEffect(() => scene.current?.setViewpoint(activeView), [activeView]);

  // Coming from a search: fly to the item as soon as the model has it, and again
  // when it turns out to be elsewhere (the model first shows where it was before),
  // until the user takes over the view.
  const target = find && state ? findObject(state.objects, find, findCamera) : null;
  useEffect(() => {
    if (!find || !target) return;
    const last = flown.current?.find === find ? flown.current : null;
    if (last?.released) return;
    const moved = last ? Math.hypot(...target.position.map((v, i) => v - last.position[i])) : Infinity;
    if (last?.id === target.id && moved < MOVED) return;
    flown.current = { find, id: target.id, position: target.position, released: false };
    setSelected(target.id);
    scene.current?.focus(target);
  }, [find, target]);

  const picked = state?.objects.find((o) => o.id === selected) ?? null;
  const empty = !state?.objects.length && !placed.length;
  const hasModel = !empty || !!state?.layout; // the view controls have something to act on

  return (
    <div className="always-dark fixed inset-x-0 top-0 bottom-[var(--tabbar)] overflow-hidden bg-bg md:left-[var(--sidebar)]">
      <div ref={host} className="absolute inset-0" role="img" aria-label="3D model of the surroundings seen by your cameras" />

      <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-wrap items-start justify-between gap-x-4 gap-y-3 bg-linear-to-b from-bg/90 to-transparent px-4 pt-[max(env(safe-area-inset-top),1.25rem)] pb-8 md:px-6">
        <div>
          <h1 className="text-[1.75rem] leading-tight font-bold tracking-tight">3D space</h1>
          <StatusLine state={state} reconnecting={!!error} />
          {mode === "fixed" && state && <RigStrip state={state} rig={rig.status} />}
          {style === "model" && !find && walked && state?.mode !== "fixed" && <ScanHint state={state} />}
          {find && (
            <Finding
              name={find}
              target={target}
              state={state}
              camera={findCamera}
              onShow={() => {
                if (!target) return;
                if (flown.current) flown.current.released = false;
                setViewpoint("orbit");
                setSelected(target.id);
                scene.current?.focus(target);
              }}
              onClose={() => router.replace("/space", { scroll: false })}
            />
          )}
        </div>
        <div className="no-scrollbar pointer-events-auto -mx-4 flex max-w-[100vw] items-center gap-2 overflow-x-auto px-4 md:mx-0 md:px-0">
          <Segmented
            className="shrink-0 bg-bar! ring-1 ring-border backdrop-blur-xl"
            label="Reconstruction mode"
            options={MODES}
            value={mode}
            onChange={(m) => m !== mode && setAsking(m)}
          />
          {hasModel && (
            <>
              <Segmented className="shrink-0 bg-bar! ring-1 ring-border backdrop-blur-xl" label="Show" options={STYLES} value={style} onChange={setStyle} />
              <Segmented
                className="shrink-0 bg-bar! ring-1 ring-border backdrop-blur-xl"
                label="Viewpoint"
                options={[
                  { value: "orbit", label: "Orbit" },
                  { value: "top", label: "Top" },
                  ...placed.map((c) => ({ value: c.device_id, label: cameraName(c), icon: <Eye className="size-3" /> })),
                ]}
                value={activeView}
                onChange={setViewpoint}
              />
              <Button
                size="sm"
                className="bg-bar! px-2.5! ring-1 ring-border backdrop-blur-xl"
                aria-label="Rebuild the model"
                title="Throw this model away and rebuild it from what the cameras see now"
                icon={<RotateCcw className="size-4" />}
                onClick={() => {
                  if (window.confirm("Rebuild the 3D model? This one is thrown away, and things the cameras can’t see now are forgotten in 3D. Your memories are kept."))
                    void reset().catch(() => undefined);
                }}
              />
            </>
          )}
          <Button
            size="sm"
            className="bg-bar! px-2.5! ring-1 ring-border backdrop-blur-xl"
            aria-label="Advanced"
            aria-expanded={advanced}
            title="Diagnostics and calibration data"
            icon={<SlidersHorizontal className="size-4" />}
            onClick={() => setAdvanced((v) => !v)}
          />
        </div>
      </div>

      {((error && !state) || state?.status === "error" || unsupported) && (
        <ErrorState
          className="absolute inset-x-4 top-44 mx-auto max-w-lg bg-surface lg:top-28"
          message={unsupported ? "This browser can't show 3D graphics (WebGL is off)." : (error ?? state?.message ?? "Something went wrong")}
        />
      )}

      {!error && !unsupported && empty && <Waiting state={state} />}

      {state && state.cameras.length > 0 && (
        <>
          <aside className="absolute bottom-6 left-6 w-64 space-y-4 rounded-2xl bg-bar p-4 ring-1 ring-border backdrop-blur-xl max-md:hidden short:hidden">
            <Contents
              state={state}
              names={names}
              selected={selected}
              onSelect={(id) => {
                setSelected(id);
                const o = state.objects.find((x) => x.id === id);
                if (o && activeView === "orbit") scene.current?.focus(o);
              }}
            />
          </aside>
          {!picked && (
            <Button
              className="absolute bottom-5 left-1/2 -translate-x-1/2 bg-bar! ring-1 ring-border backdrop-blur-xl md:not-short:hidden"
              icon={<List className="size-5" />}
              onClick={() => setListing(true)}
            >
              {state.objects.length ? `${state.objects.length} things` : "Cameras"}
            </Button>
          )}
          <Dialog open={listing} onClose={() => setListing(false)} title="In this space">
            <div className="space-y-6 px-5 pb-6">
              <Contents
                state={state}
                names={names}
                selected={selected}
                onSelect={(id) => {
                  setSelected(id);
                  setListing(false);
                  const o = state.objects.find((x) => x.id === id);
                  if (o) scene.current?.focus(o);
                }}
              />
            </div>
          </Dialog>
        </>
      )}

      {/* Beside the model, not over it: the layer switches change what it shows. */}
      {advanced && (
        <aside
          aria-label="Advanced"
          className="animate-fade-in absolute inset-x-4 bottom-4 z-20 max-h-[60%] overflow-y-auto rounded-2xl bg-bar p-4 text-xs ring-1 ring-border backdrop-blur-xl md:top-24 md:bottom-auto md:left-auto md:w-96 md:max-h-[calc(100%-8rem)]"
        >
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-base font-semibold">Advanced</h2>
            <button type="button" onClick={() => setAdvanced(false)} aria-label="Close advanced" className="-my-1.5 -mr-1.5 rounded-full p-2.5 text-muted hover:bg-white/10 hover:text-fg">
              <X className="size-4" />
            </button>
          </div>
          {state?.mode === "fixed" && <Benchmark state={state} />}
          {state && state.mode !== "fixed" && <RoomSize state={state} />}
          <RigDetails state={state} />
          {state && <Diagnostics state={state} layers={layers} onChange={setLayers} />}
        </aside>
      )}
      {picked && !advanced && <Details object={picked} names={names} onClose={() => setSelected(null)} />}
      <ModeDialog
        to={asking}
        rig={rig}
        onClose={() => {
          setAsking(null);
          rig.setError("");
        }}
      />
    </div>
  );
}

/** Switching modes throws the current model away, so it is asked first. Fixed
 * mode can only start once all three cameras are calibrated. */
function ModeDialog({ to, rig, onClose }: { to: Mode | null; rig: ReturnType<typeof useRig>; onClose: () => void }) {
  const [sync, setSync] = useState<import("@/types").SyncMode>("best");
  const cameras = rigCameras(rig.status);
  const ready = rigReady(rig.status);
  const problem = rig.error ? pauseReason(rig.error, rig.status) : null;
  async function confirm() {
    const done =
      to === "fixed"
        ? await rig.run("start", { sync, height: savedHeight(rig.status) ?? 0 })
        : await rig.run("handheld");
    if (done) onClose();
  }
  return (
    <Dialog open={to !== null} onClose={onClose} title={to === "fixed" ? "Use fixed cameras" : "Use automatic mode"}>
      <div className="space-y-4 px-5 pb-6 text-sm text-muted">
        {to === "fixed" ? (
          <>
            <p>
              Three mounted phones with measured positions. Environment <span className="text-fg">{rig.environment}</span>.
            </p>
            {rig.status ? (
              <ul className="space-y-1.5">
                {cameras.map((c) => (
                  <li key={c.role} className="flex items-center gap-2">
                    <StatusDot tone={c.step === "ready" ? "success" : c.step === "offline" ? "neutral" : "warning"} />
                    <span className="text-fg">{c.label}</span>
                    <span className="ml-auto text-xs text-subtle">{stepText(c)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="flex items-center gap-2">
                <Spinner className="size-3" /> Checking the cameras…
              </p>
            )}
            <SyncChoice value={sync} change={setSync} />
            {rig.status && !ready && <p>These cameras need calibrating first.</p>}
          </>
        ) : (
          <p>
            Camera positions are estimated again from what the cameras see. The saved calibration is kept, so you can
            switch back.
          </p>
        )}
        <p className="text-xs text-subtle">Switching rebuilds the 3D model from scratch.</p>
        {problem && (
          <p role="alert" className="text-warning">
            {problem.cameras.length ? `${problem.cameras.join(" / ")}: ` : ""}
            {problem.text}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {to === "fixed" && rig.status && !ready ? (
            <Link href="/space/calibrate">
              <Button size="sm" variant="primary">
                Calibrate cameras
              </Button>
            </Link>
          ) : (
            <Button
              size="sm"
              variant="primary"
              loading={rig.busy}
              disabled={rig.busy || (to === "fixed" && !ready)}
              onClick={() => void confirm()}
            >
              {to === "fixed" ? "Start reconstruction" : "Switch to automatic"}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/** Fixed mode at a glance: one dot per camera, and why the model is paused. */
function RigStrip({ state, rig }: { state: SpaceState; rig: RigStatus | null }) {
  const live = state.status === "live";
  const paused = !live && state.message ? pauseReason(state.message, rig) : null;
  const tone = (label: string, step: string): DotTone =>
    paused?.cameras.includes(label)
      ? "danger"
      : !rig
        ? "neutral" // not checked yet
        : step !== "ready"
          ? "warning"
          : live
            ? "success"
            : "neutral";
  const recalibrate = paused && /moved|changed|recalibrate/i.test(paused.text);
  const drifted = live ? driftNotes(state.cameras) : [];
  return (
    <div className="pointer-events-auto mt-2 max-w-sm space-y-1 text-xs">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {rigCameras(rig).map((c) => (
          <span key={c.role} className="flex items-center gap-1.5" title={stepText(c)}>
            <StatusDot tone={tone(c.label, c.step)} />
            {c.label}
          </span>
        ))}
      </p>
      {drifted.map((note) => (
        <p key={note} className="text-muted">
          {note}.
        </p>
      ))}
      {paused && (
        <p className="text-warning/90">
          {paused.cameras.length ? `${paused.cameras.join(" / ")}: ` : ""}
          {paused.text}
          {recalibrate && (
            <>
              {" "}
              <CalibrationLink>Recalibrate</CalibrationLink>
            </>
          )}
        </p>
      )}
    </div>
  );
}

/** What became of "Show me where". The model only knows what the cameras have
 * seen since it was started, so it says so instead of pointing somewhere wrong. */
function Finding({
  name,
  target,
  state,
  camera,
  onShow,
  onClose,
}: {
  name: string;
  target: SpaceObject | null;
  state: SpaceState | null;
  camera: string | null;
  onShow: () => void;
  onClose: () => void;
}) {
  const online = state?.status !== "no_cameras" && (!camera || !!state?.cameras.some((c) => c.device_id === camera));
  const text = target
    ? target.visible
      ? `Your ${name}: ${standsOn(target).toLowerCase() || "in view now"}`
      : `Your ${name}: last seen ${standsOn(target).toLowerCase() || "here"}`
    : state?.status === "no_cameras" || (state?.status === "live" && !online)
      ? `The camera that saw your ${name} is offline. Start it to see the place here.`
      : state?.status === "live"
        ? `No ${name} in the model yet. Point a camera at where it was last seen.`
        : `Looking for your ${name}…`;
  return (
    <div
      role="status"
      className="pointer-events-auto mt-2 flex max-w-sm items-center gap-2 rounded-full bg-bar py-1.5 pr-2 pl-4 text-xs ring-1 ring-border backdrop-blur-xl"
    >
      <Search className="size-3.5 shrink-0 text-accent" />
      <span className="min-w-0 flex-1">{text}</span>
      {!target && !online && (
        <Link href={`/search?q=${encodeURIComponent(name)}`} className="shrink-0 rounded px-1.5 py-1 text-accent hover:bg-white/10">
          See the picture
        </Link>
      )}
      {target && (
        <button type="button" onClick={onShow} className="shrink-0 rounded px-1.5 py-1 text-accent hover:bg-white/10">
          Show
        </button>
      )}
      <button type="button" onClick={onClose} aria-label="Stop looking" className="shrink-0 rounded p-1 text-muted hover:bg-white/10 hover:text-fg">
        <X className="size-3.5" />
      </button>
    </div>
  );
}

function Contents({
  state,
  names,
  selected,
  onSelect,
}: {
  state: SpaceState;
  names: Map<string, string>;
  selected: number | null;
  onSelect: (id: number | null) => void;
}) {
  return (
    <>
      <CameraList cameras={state.cameras} names={names} />
      <ShelfList shelves={state.shelves ?? []} />
      <ObjectList objects={state.objects} selected={selected} onSelect={onSelect} />
    </>
  );
}

function StatusLine({ state, reconnecting }: { state: SpaceState | null; reconnecting: boolean }) {
  if (reconnecting)
    return (
      <p className="mt-1 flex items-center gap-2 text-xs text-muted">
        <Spinner className="size-3" /> Reconnecting…
      </p>
    );
  if (!state) return <p className="mt-1 text-xs text-subtle">Connecting…</p>;
  const live = state.status === "live";
  const busy = state.status === "loading" || state.status === "searching";
  return (
    <p className="mt-1 flex items-center gap-2 text-xs text-muted">
      {busy ? <Spinner className="size-3" /> : <StatusDot tone={live ? "success" : "neutral"} pulse={live} />}
      {live ? "Live" : state.mode === "fixed" && state.status === "searching" ? "Paused" : state.message}
      {live && (
        <span
          className="text-subtle max-md:hidden"
          title={
            state.mode === "fixed" ? (state.scale_source === "landmarks" ? "Experimental background reference scale." : "Measured camera poses. Depth anchored at the board.") : state.scale_source === "measured"
              ? "Sizes come from a camera's tape-measured height (Advanced → Room size)."
              : state.scale_source === "objects"
              ? `Sizes are estimated from ${state.scale_references} sightings of things with a known size, like laptops and mugs.`
              : "Nothing with a known size is in view yet, so distances are a guess. Advanced → Room size sets the true size."
          }
        >
          {state.mode === "fixed" ? "Fixed rig · experimental depth" : state.scale_source === "measured" ? "Measured scale" : state.scale_source === "objects" ? "Estimated scale" : "Scale unknown"} · 1 square = 0.5 m
        </span>
      )}
    </p>
  );
}

/** "Room 70% scanned · turn the camera left, toward the glowing side": the
 * unscanned sides glow on the floor; this says which way to turn to reach them. */
function ScanHint({ state }: { state: SpaceState | null }) {
  const coverage = state?.coverage;
  if (state?.status !== "live" || !coverage || coverage.scanned >= WELL_SCANNED) return null;
  const placed = state.cameras.filter((c) => c.placed);
  const turn = placed.length === 1 ? turnToward(coverage, placed[0]) : null;
  return (
    <p className="animate-fade-in mt-1 text-xs text-muted">
      <span className="text-warning/90">Room {Math.round(coverage.scanned * 100)}% scanned</span>
      {" · "}
      {turn === "ahead" ? "keep the camera on the glowing side" : `turn the camera ${turn ? `${turn}, ` : ""}toward the glowing side`}
    </p>
  );
}

/** Which way the camera has to turn to face the middle of the biggest unscanned side. */
function turnToward(coverage: SpaceCoverage, camera: SpaceCamera): "left" | "right" | "around" | "ahead" | null {
  const { position, forward, right } = camera;
  if (coverage.gap_bearing === null || !position || !forward || !right) return null;
  const n = coverage.seen.length;
  const reach = coverage.reach[Math.floor((coverage.gap_bearing / (Math.PI * 2)) * n) % n];
  const dx = coverage.center[0] + Math.cos(coverage.gap_bearing) * reach - position[0];
  const dz = coverage.center[1] + Math.sin(coverage.gap_bearing) * reach - position[2];
  const angle = Math.atan2(dx * right[0] + dz * right[2], dx * forward[0] + dz * forward[2]);
  if (Math.abs(angle) < Math.PI / 7) return "ahead";
  if (Math.abs(angle) > (Math.PI * 3) / 4) return "around";
  return angle > 0 ? "right" : "left";
}

function Waiting({ state }: { state: SpaceState | null }) {
  if (state?.status === "no_cameras") {
    return (
      <EmptyState
        className="absolute inset-0"
        icon={<Box className="size-5" />}
        title="No camera is online"
        description="Start one camera to build a 3D model of what it sees. Add a second one whose view overlaps and both are matched into the same model."
        action={
          <Link href="/cameras">
            <Button variant="primary" size="sm" icon={<Smartphone className="size-3.5" />}>
              Set up cameras
            </Button>
          </Link>
        }
      />
    );
  }
  if (state?.status === "off") {
    return <EmptyState className="absolute inset-0" icon={<Box className="size-5" />} title="3D space is off" description={state.message} />;
  }
  return null;
}

function CameraList({ cameras, names }: { cameras: SpaceCamera[]; names: Map<string, string> }) {
  return (
    <section>
      <h2 className="mb-1.5 text-xs font-semibold text-muted">Cameras</h2>
      <ul className="space-y-1.5">
        {cameras.map((c, i) => {
          const partners = c.matched_with.map((id) => names.get(id) ?? id).join(", ");
          return (
            <li key={c.device_id} className="text-xs">
              <p className="flex items-center gap-2">
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ background: c.placed ? CAMERA_COLORS[i % CAMERA_COLORS.length] : "var(--color-subtle)" }}
                />
                <span className="truncate">{cameraName(c)}</span>
              </p>
              <p className="mt-0.5 flex items-start gap-1 pl-4 text-[12px] leading-snug text-subtle">
                {!c.placed ? (
                  <>
                    <Unlink className="mt-0.5 size-3 shrink-0" />{" "}
                    {c.hint ??
                      (cameras.length > 1
                        ? "Not matched. Point it at something the others see."
                        : "Not matched. Point it back at the mapped area.")}
                  </>
                ) : partners ? (
                  <>
                    <Link2 className="mt-0.5 size-3 shrink-0" /> Matched with {partners}
                  </>
                ) : c.moving ? (
                  "Moving, extending the map"
                ) : (
                  "In the model"
                )}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ShelfList({ shelves }: { shelves: SpaceShelf[] }) {
  if (!shelves.length) return null;
  return (
    <section>
      <h2 className="mb-1.5 text-xs font-semibold text-muted">Shelves</h2>
      <ul className="-mx-1">
        {shelves.map((s) => (
          <li key={s.id}>
            <Link href="/inventory" className="flex items-center gap-2 rounded px-1.5 py-2 text-sm hover:bg-white/5 md:py-1 md:text-xs">
              <span className="size-2 shrink-0 rounded-sm" style={{ background: shelfColor(s) }} />
              <span className="min-w-0 flex-1 truncate">{s.product}</span>
              <span className="shrink-0 text-[12px] text-subtle">{shelfStatus(s)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ObjectList({
  objects,
  selected,
  onSelect,
}: {
  objects: SpaceObject[];
  selected: number | null;
  onSelect: (id: number | null) => void;
}) {
  if (!objects.length) return null;
  const order = { person: 0, item: 1, furniture: 2 };
  const sorted = [...objects].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name) || a.id - b.id);
  return (
    <section>
      <h2 className="mb-1.5 text-xs font-semibold text-muted">Things ({objects.length})</h2>
      <ul className="-mx-1 md:max-h-[34dvh] md:overflow-y-auto">
        {sorted.map((o) => (
          <li key={o.id}>
            <button
              type="button"
              onClick={() => onSelect(o.id === selected ? null : o.id)}
              aria-pressed={o.id === selected}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded px-1.5 py-2 text-left text-sm md:py-1 md:text-xs",
                o.id === selected ? "bg-accent/20" : "hover:bg-white/5",
                !o.visible && "text-subtle",
              )}
            >
              <span className="truncate">{o.name}</span>
              <span className="shrink-0 text-[12px] text-subtle">
                {!o.visible ? "last seen here" : o.cameras.length > 1 ? `${o.cameras.length} cameras` : ""}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Details({ object: o, names, onClose }: { object: SpaceObject; names: Map<string, string>; onClose: () => void }) {
  const cm = (m: number) => Math.round(m * 100);
  return (
    <div className="animate-fade-in absolute inset-x-4 bottom-4 rounded-2xl bg-bar p-4 text-xs ring-1 ring-border backdrop-blur-xl md:left-auto md:right-6 md:bottom-6 md:w-72">
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 text-base font-semibold wrap-break-word">{titleCase(o.name)}</p>
        <button type="button" onClick={onClose} aria-label="Close details" className="-my-2 -mr-2 rounded-full p-2.5 text-muted hover:bg-white/10 hover:text-fg">
          <X className="size-3.5" />
        </button>
      </div>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-muted">
        <dt className="text-subtle">Seen by</dt>
        <dd>
          {o.visible
            ? o.cameras.map((c) => names.get(c) ?? c).join(", ")
            : `No camera now (${Math.round(o.seconds_since_seen)} s ago)`}
        </dd>
        <dt className="text-subtle">Size</dt>
        <dd>about {o.kind === "person" ? `${cm(o.size[1])} cm tall` : `${o.size.map(cm).join(" × ")} cm`}</dd>
        {o.kind === "item" && (
          <>
            <dt className="text-subtle">Where</dt>
            <dd>
              {standsOn(o)}
              {o.position[1] > 0.02 && ` about ${cm(o.position[1])} cm above the floor`}
            </dd>
          </>
        )}
      </dl>
      {o.kind === "item" && (
        <Link href={`/search?q=${encodeURIComponent(o.name)}`} className="mt-3 block">
          <Button size="sm" className="w-full" icon={<Search className="size-3.5" />}>
            Find in memories
          </Button>
        </Link>
      )}
    </div>
  );
}
