"use client";

import { useId, useState, type ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";
import { cn } from "@/lib/cn";

const WIDTH = 288;

/** Everything that isn't needed all the time, behind one button. Tap outside or Esc to close. */
export function OptionsMenu({ children }: { children: ReactNode }) {
  const id = useId();
  const [at, setAt] = useState({ top: 0, left: 0 });
  return (
    <>
      <button
        type="button"
        popoverTarget={id}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ top: r.bottom + 8, left: Math.max(8, Math.min(r.right, window.innerWidth - 8) - WIDTH) });
        }}
        className="pressable inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full bg-fill px-3.5 text-xs font-medium text-fg max-md:-order-1"
      >
        <SlidersHorizontal className="size-3.5" /> Options
      </button>
      {/* The browser's top layer: never cut off by the toolbar's sideways scroll. */}
      <div
        id={id}
        popover="auto"
        className="m-0 space-y-1 overflow-y-auto rounded-2xl bg-elevated p-2 text-fg shadow-xl ring-1 ring-border"
        style={{ top: at.top, left: at.left, right: "auto", bottom: "auto", width: WIDTH, maxWidth: "calc(100vw - 1rem)", maxHeight: `calc(100dvh - ${at.top + 8}px)` }}
      >
        {children}
      </div>
    </>
  );
}

export function OptionSwitch({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className="flex min-h-10 w-full items-center justify-between gap-3 rounded-xl px-3 text-sm hover:bg-fill">
      {label}
      <span className={cn("flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors", on ? "bg-success" : "bg-border-strong")}>
        <span className={cn("size-5 rounded-full bg-white shadow-sm transition-transform", on && "translate-x-4")} />
      </span>
    </button>
  );
}

/** A setting with its own control. */
export function OptionRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-10 items-center justify-between gap-3 px-3 text-sm">
      {label}
      <div className="flex min-w-0 items-center gap-2">{children}</div>
    </div>
  );
}

/** What the colours in the drawing mean. */
export function ColourKey({ items }: { items: { className: string; label: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1.5 border-t border-border px-3 pt-2.5 pb-1.5 text-xs text-subtle">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span className={cn("size-2.5 shrink-0 rounded-sm", i.className)} /> {i.label}
        </li>
      ))}
    </ul>
  );
}
