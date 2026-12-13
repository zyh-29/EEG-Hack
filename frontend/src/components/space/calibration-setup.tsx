"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Camera, Check, RefreshCw } from "lucide-react";
import { SyncChoice } from "./sync-mode";
import { useRig } from "@/hooks/use-rig";
import {
  BOARD_ROUNDS, LENS_VIEWS, MAX_BOARD_DISTANCE_M, MAX_SCREEN_DISTANCE_M, PRINTED_SIDE_M, loadBoardSide, pauseReason,
  rigCameras, rigReady, saveBoardSide, savedHeight, stepText, type RigCamera,
} from "@/lib/space/rig";
import { cn } from "@/lib/cn";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusDot, type DotTone } from "@/components/ui/status-dot";

const TONE: Record<RigCamera["step"], DotTone> = {
  offline: "neutral",
  changed: "danger",
  lens: "warning",
  board: "warning",
  ready: "success",
};

/** Guided calibration of three fixed phones: connect, fit each lens, measure the
 * shared board, start. Same backend steps as before; one step at a time. */
export function CalibrationSetup() {
  const [sync, setSync] = useState<import("@/types").SyncMode>("best");
  const router = useRouter();
  const { environment, setEnvironment, status, busy, error, run } = useRig();
  const [table, setTable] = useState(false);
  const [height, setHeight] = useState("");
  const [heightTouched, setHeightTouched] = useState(false);
  // The shared board: the A3 print, or the same markers on a tablet screen (smaller).
  const [onScreen, setOnScreen] = useState(false);
  const [sideCm, setSideCm] = useState("");
  // localStorage is only there after mount.
  // eslint-disable-next-line react-hooks/set-state-in-effect -- read once after mount
  useEffect(() => { const s = loadBoardSide(); if (s) { setOnScreen(true); setSideCm(String(Math.round(s * 1000) / 10)); } }, []);
  const side = onScreen ? Number(sideCm) / 100 : PRINTED_SIDE_M;
  const sideOk = !onScreen || (side >= 0.02 && side <= 0.2);
  const reach = onScreen ? MAX_SCREEN_DISTANCE_M : MAX_BOARD_DISTANCE_M;
  const chooseBoard = (screen: boolean, cm = sideCm) => {
    setOnScreen(screen);
    setSideCm(cm);
    const value = Number(cm) / 100;
    saveBoardSide(screen && value >= 0.02 && value <= 0.2 ? value : null);
  };

  const cameras = rigCameras(status);
  const connected = cameras.filter((c) => c.device).length;
  const lensesDone = cameras.every((c) => c.step === "board" || c.step === "ready");
  const meters = table ? Number(height) : 0;
  const heightOk = !table || (meters > 0 && meters <= 2.5);
  const boardsDone = rigReady(status) && status!.cameras.every((c) => c.pose?.height === meters);
  const problem = error ? pauseReason(error, status) : null;

  async function check() {
    const next = await run("resume");
    const saved = next?.height ?? savedHeight(next);
    if (saved != null && !heightTouched) {
      setTable(saved > 0);
      setHeight(saved > 0 ? String(saved) : "");
    }
  }

  /** Skip the 12 ChArUco views: estimate every lens still missing from the
   * GridBoard each phone sees now. */
  async function estimateAll() {
    for (const c of cameras) {
      if (c.device && (c.step === "lens" || c.step === "changed")) await run("estimate_lens", { device: c.device, side });
    }
  }

  async function start() {
    if (await run("start", { sync, height: meters })) router.push("/space");
  }

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader
        title="Calibrate fixed cameras"
        description="Measure where three mounted phones are, once. The 3D space then uses those positions instead of guessing them."
        back={{ href: "/space", label: "3D space" }}
      />

      <Card className="mb-4 p-5 text-sm text-muted">
        <p className="font-medium text-fg">Before you start</p>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>
            Print the A3 boards at 100% size (docs/calibration). In a hurry, the GridBoard (sheet 02) alone is enough:
            step 2 can estimate each lens from it.
          </li>
          <li>
            Mount the phones so each is within about {MAX_BOARD_DISTANCE_M} m of where the shared board will lie. Farther
            away its markers are too small to find, and the model pauses.
          </li>
          <li>Keep zoom, lens and orientation the same from now on. Changing them means calibrating again.</li>
        </ul>
        <div className="mt-3 space-y-2 border-t border-border pt-3">
          <p className="font-medium text-fg">Shared board</p>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-xs">
              Shown on
              <select
                value={onScreen ? "screen" : "print"}
                onChange={(e) => chooseBoard(e.target.value === "screen")}
                className="rounded-lg border border-border bg-bg px-2 py-1.5 text-sm text-fg"
              >
                <option value="print">Printed A3 (12 cm markers)</option>
                <option value="screen">iPad or tablet screen</option>
              </select>
            </label>
            {onScreen && (
              <label className="flex flex-col gap-1 text-xs">
                Marker side shown on the tablet (cm)
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="2"
                  max="20"
                  placeholder="6.10"
                  value={sideCm}
                  onChange={(e) => chooseBoard(true, e.target.value)}
                  className="w-28 rounded-lg border border-border bg-bg px-2 py-1.5 text-sm text-fg"
                />
              </label>
            )}
          </div>
          {onScreen && (
            <p className="text-xs">
              On the tablet open <b className="text-fg">/calibration-board.html</b> on this same site (no sign-in), turn the
              brightness up, lay it flat and copy the marker side it shows into the box above. Keep the phones within
              about {MAX_SCREEN_DISTANCE_M} m of it and avoid reflections of lamps on the screen.
            </p>
          )}
          {!sideOk && <p className="text-xs text-warning">Enter the marker side the tablet shows, between 2 and 20 cm.</p>}
        </div>
      </Card>

      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <Step n={1} title="Connect three cameras" done={connected === 3}>
          <p>
            On each phone open <Link className="text-accent underline" href="/station">Station</Link>. Under{" "}
            <b>Advanced</b>, enter the same environment ID, choose role camera_a, camera_b or camera_c, tick{" "}
            <b>Part of a fixed rig</b>, then start watching.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-xs">
              Environment
              <input
                value={environment}
                maxLength={64}
                onChange={(e) => { setEnvironment(e.target.value); setHeightTouched(false); setHeight(""); setTable(false); }}
                className="w-44 rounded-lg border border-border bg-bg px-2 py-1.5 text-sm text-fg"
              />
            </label>
            <Button size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => void check()}>
              {status ? "Resume calibration" : "Check cameras / resume"}
            </Button>
          </div>
          {status && <>
            <CameraRows cameras={cameras} />
            <p className="text-xs text-muted">{status.draft_error ?? (status.updated
              ? "Autosaved · " + new Date(status.updated).toLocaleString()
              : "Accepted captures save automatically. Discard restores your last validated rig.")}</p>
            <div className="flex flex-wrap gap-3">
              <Button size="sm" disabled={!!status.draft_error} onClick={() => void run("save")}>Save progress</Button>
              <button type="button" onClick={() => {
                if (confirm("Start over on all three lenses? Saved calibration stays intact.")) void run("restart");
              }}>Restart calibration</button>
              {status.draft_id && <button type="button" className="text-warning" onClick={() => {
                if (confirm("Discard all unfinished captures?")) void run("discard").then(s => {
                  const h = savedHeight(s) ?? 0;
                  setHeightTouched(false); setTable(h > 0); setHeight(h ? String(h) : "");
                });
              }}>Discard draft</button>}
            </div>
          </>}
        </Step>

        {status && (
          <Step n={2} title="Calibrate each lens" done={lensesDone}>
            <p>
              Hold the ChArUco board (sheet 01) in front of one phone, still for 2 seconds, then capture. Get{" "}
              {LENS_VIEWS} different views per phone: near and far, tilted each way, in every corner of the picture.
            </p>
            <div className="flex flex-wrap items-center gap-3 rounded-xl bg-fill px-3 py-2">
              <p className="min-w-0 flex-1 text-xs">
                <b className="text-fg">Short on time?</b> Lay the GridBoard (sheet 02, or the tablet showing it) where all three phones see it, at an
                angle to each camera, and estimate the lenses from it instead. Quicker, a few percent less exact.
              </p>
              <Button
                size="sm"
                disabled={!sideOk || !cameras.some((c) => c.device && (c.step === "lens" || c.step === "changed"))}
                onClick={() => void estimateAll()}
              >
                Estimate lenses from the board
              </Button>
            </div>
            <ul className="space-y-2">
              {cameras.map((c) => (
                <li key={c.role} className="flex flex-wrap items-center gap-2 rounded-xl bg-fill px-3 py-2">
                  <StatusDot tone={TONE[c.step]} />
                  <span className="w-20 font-medium text-fg">{c.label}</span>
                  {c.step === "offline" ? (
                    <span className="text-subtle">Not connected</span>
                  ) : c.step === "lens" || c.step === "changed" ? (
                    <>
                      {c.step === "changed" && <Badge tone="danger">Settings changed</Badge>}
                      <Button
                        size="sm"
                        icon={<Camera className="size-3.5" />}
                        disabled={c.step === "changed"}
                        onClick={() => void run("lens", { device: c.device! })}
                      >
                        Capture {Math.min(c.samples, LENS_VIEWS)}/{LENS_VIEWS}
                      </Button>
                    </>
                  ) : (
                    <Badge tone="success">
                      <Check className="size-3" /> {c.estimated ? "Lens estimated" : "Lens done"}
                    </Badge>
                  )}
                  {c.device && c.step !== "offline" && (
                    <button
                      type="button"
                      className="ml-auto text-xs text-subtle underline hover:text-fg"
                      onClick={() => void run("reset_lens", { device: c.device! })}
                    >
                      Start this lens over
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </Step>
        )}

        {status && (
          <Step n={3} title="Measure the shared board" done={boardsDone} disabled={!lensesDone}>
            <p>
              Lay the GridBoard (sheet 02, or the tablet showing it) flat where all three phones can see it, within {reach} m
              of each. Leave it there: the live model checks it every round. Capture three times, a few seconds apart.
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex flex-col gap-1 text-xs">
                The board lies on
                <select
                  value={table ? "table" : "floor"}
                  onChange={(e) => {
                    setTable(e.target.value === "table");
                    setHeightTouched(true);
                  }}
                  className="rounded-lg border border-border bg-bg px-2 py-1.5 text-sm text-fg"
                >
                  <option value="floor">the floor</option>
                  <option value="table">a table</option>
                </select>
              </label>
              {table && (
                <label className="flex flex-col gap-1 text-xs">
                  Height of its printed face (m)
                  <input
                    type="number"
                    step="0.001"
                    min="0.001"
                    max="2.5"
                    value={height}
                    onChange={(e) => {
                      setHeight(e.target.value);
                      setHeightTouched(true);
                    }}
                    className="w-28 rounded-lg border border-border bg-bg px-2 py-1.5 text-sm text-fg"
                  />
                </label>
              )}
              <Button
                size="sm"
                icon={<Camera className="size-3.5" />}
                disabled={!lensesDone || !heightOk || !sideOk}
                onClick={() => void run("pose", { height: meters, side })}
              >
                Capture all · {status.rounds}/{BOARD_ROUNDS}
              </Button>
            </div>
            {rigReady(status) && !boardsDone && (
              <p className="text-warning">The board height changed since it was measured. Capture all three again.</p>
            )}
          </Step>
        )}

        {status && (
          <Step n={4} title="Start" done={false} disabled={!boardsDone}>
            <SyncChoice value={sync} change={setSync} />
            <p>Starting replaces the automatic model with the measured one. You can switch back on the 3D page.</p>
            <Button variant="primary" disabled={!boardsDone || !heightOk} onClick={() => void start()}>
              Start fixed reconstruction
            </Button>
          </Step>
        )}
      </fieldset>

      {/* Sticks to the bottom of the screen: a refused capture says why right where you are. */}
      <p
        role="status"
        aria-live="polite"
        className={cn("sticky bottom-4 mt-4 min-h-5 text-sm", (busy || problem) && "rounded-xl bg-bar px-3 py-2 ring-1 ring-border backdrop-blur-xl")}
      >
        {busy ? (
          <span className="text-muted">Checking the cameras…</span>
        ) : problem ? (
          <span className="text-warning">
            {problem.cameras.length ? `${problem.cameras.join(" / ")}: ` : ""}
            {problem.text}
          </span>
        ) : null}
      </p>
    </div>
  );
}

function Step({
  n,
  title,
  done,
  disabled = false,
  children,
}: {
  n: number;
  title: string;
  done: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Card className={cn("space-y-3 p-5 text-sm leading-relaxed text-muted", disabled && "opacity-50")}>
      <h2 className="flex items-center gap-2.5 text-base font-semibold text-fg">
        <span
          className={cn(
            "flex size-6 items-center justify-center rounded-full text-xs",
            done ? "bg-success text-white" : "bg-fill text-muted",
          )}
        >
          {done ? <Check className="size-3.5" /> : n}
        </span>
        {title}
      </h2>
      <fieldset disabled={disabled} className="min-w-0 space-y-3">
        {children}
      </fieldset>
    </Card>
  );
}

function CameraRows({ cameras }: { cameras: RigCamera[] }) {
  return (
    <ul className="grid gap-2 sm:grid-cols-3">
      {cameras.map((c) => (
        <li key={c.role} className="flex items-center gap-2 rounded-xl bg-fill px-3 py-2">
          <StatusDot tone={TONE[c.step]} />
          <span className="font-medium text-fg">{c.label}</span>
          <span className="ml-auto text-xs text-subtle">{stepText(c)}</span>
        </li>
      ))}
    </ul>
  );
}

/** The way into the setup from the 3D page. */
export function CalibrationLink({ children }: { children?: ReactNode }) {
  return (
    <Link href="/space/calibrate" className="text-accent underline">
      {children ?? "Open calibration setup"}
    </Link>
  );
}
