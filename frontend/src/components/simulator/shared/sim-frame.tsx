"use client";

import { useState, type ReactNode } from "react";
import { Maximize2, Minimize2, PanelRight } from "lucide-react";
import { cn } from "@/lib/cn";

/**
 * Lays out a simulator: toolbar, stage (the drawing), details panel. The element
 * tree is the same in and out of full screen, only classes change, so the 3D
 * scene is never remounted and the simulation carries on.
 */
export function SimFrame({
  full,
  onExit,
  title,
  banner,
  toolbar,
  stage,
  below,
  panel,
  panelLabel = "Details",
  panelOpen: controlled,
  onPanelOpen,
  gridClassName = "lg:grid-cols-[minmax(0,1fr)_22rem]",
}: {
  full: boolean;
  onExit: () => void;
  title: string;
  /** Takes its own row above everything in full screen, so it never hides the controls. */
  banner?: ReactNode;
  toolbar: ReactNode;
  /** Must fill its parent's height (h-full) when full. */
  stage: ReactNode;
  /** Legend and notes under the stage; left out in full screen. */
  below?: ReactNode;
  /** Left out: the stage has the page to itself. */
  panel?: ReactNode;
  /** In full screen; kept here unless the simulator needs to open it itself. */
  panelOpen?: boolean;
  onPanelOpen?: (open: boolean) => void;
  panelLabel?: string;
  /** Page layout of stage and panel when not full screen. */
  gridClassName?: string;
}) {
  const [own, setOwn] = useState(false);
  const panelOpen = controlled ?? own;
  const setPanelOpen = onPanelOpen ?? setOwn;
  return (
    <div
      className={cn(
        full
          ? "fixed inset-0 z-[55] flex h-dvh flex-col gap-2 bg-bg pt-[max(env(safe-area-inset-top),0.5rem)] pr-[max(env(safe-area-inset-right),0.5rem)] pb-[max(env(safe-area-inset-bottom),0.5rem)] pl-[max(env(safe-area-inset-left),0.5rem)]"
          : "space-y-4",
      )}
    >
      {banner}
      <div className={cn(full && "flex shrink-0 items-start gap-2")}>
        {/* Full screen on a phone: one row that scrolls sideways, so the stage keeps the height. */}
        <div className={cn("min-w-0", full && "flex-1 overflow-x-auto no-scrollbar [&>*]:w-max [&>*]:min-w-full [&>*]:flex-nowrap lg:[&>*]:w-full lg:[&>*]:flex-wrap")}>{toolbar}</div>
        <div className={cn("shrink-0 gap-2", full ? "flex" : "hidden")}>
          {panel && (
            <RoundButton label={panelOpen ? `Hide ${panelLabel.toLowerCase()}` : `Show ${panelLabel.toLowerCase()}`} pressed={panelOpen} onClick={() => setPanelOpen(!panelOpen)}>
              <PanelRight className="size-5" />
            </RoundButton>
          )}
          <RoundButton label={`Leave full screen: ${title}`} onClick={onExit}>
            <Minimize2 className="size-5" />
          </RoundButton>
        </div>
      </div>
      <div className={cn(full ? "flex min-h-0 flex-1 flex-col gap-2 landscape:flex-row md:flex-row" : cn("grid items-start gap-4", !!panel && gridClassName))}>
        <div className={cn("min-w-0", full ? "min-h-0 flex-1" : "space-y-3")}>
          {stage}
          <div className={cn(full ? "hidden" : "space-y-3")}>{below}</div>
        </div>
        {panel && (
          <div
            className={cn(
              "min-w-0",
              full &&
                (panelOpen
                  ? "max-h-[45dvh] shrink-0 overflow-y-auto overscroll-contain landscape:max-h-none landscape:w-[min(22rem,45vw)] md:max-h-none md:w-88"
                  : "hidden"),
            )}
          >
            {panel}
          </div>
        )}
      </div>
    </div>
  );
}

export function FullscreenButton({ onClick, className }: { onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn("pressable inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full bg-fill px-3.5 text-xs font-medium text-fg", className)}
    >
      <Maximize2 className="size-3.5" /> Full screen
    </button>
  );
}

function RoundButton({ label, pressed, onClick, children }: { label: string; pressed?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn("pressable flex size-11 items-center justify-center rounded-full shadow-card", pressed ? "bg-accent text-white" : "bg-surface text-fg")}
    >
      {children}
    </button>
  );
}

/** Holds a drawing with a fixed shape: full width on the page, as large as fits in full screen. */
export function FitBox({ full, ratio, className, children }: { full: boolean; ratio: number; className?: string; children: ReactNode }) {
  return (
    <div className={cn(full && "flex size-full items-center justify-center [container-type:size]", className)}>
      <div className="relative w-full" style={full ? { width: `min(100cqw, calc(100cqh * ${ratio}))` } : undefined}>
        {children}
      </div>
    </div>
  );
}
