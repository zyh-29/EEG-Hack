"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { Columns2, Grid2x2, Square } from "lucide-react";
import { cn } from "@/lib/cn";
import { Segmented } from "@/components/ui/segmented";
import type { ExtraViews } from "./extra-views";

export type AngleCount = "1" | "2" | "4";

export interface AngleOption {
  value: string;
  label: string;
  /** Heading in the picker, e.g. "Cameras". */
  group?: string;
}

export function AngleCountPicker({ value, onChange }: { value: AngleCount; onChange: (v: AngleCount) => void }) {
  return (
    <Segmented<AngleCount>
      label="Angles shown at once"
      value={value}
      onChange={onChange}
      className="shrink-0"
      options={[
        { value: "1", label: "1 view", icon: <Square className="size-3.5" /> },
        { value: "2", label: "2 views", icon: <Columns2 className="size-3.5" /> },
        { value: "4", label: "4 views", icon: <Grid2x2 className="size-3.5" /> },
      ]}
    />
  );
}

/**
 * The main 3D view (children) and up to three more angles on the same scene.
 * Fills its parent, which sets the height. Two views stack on a tall phone and
 * sit side by side on a wide screen; four are always 2 by 2.
 */
export function AngleGrid({
  count,
  options,
  angles,
  onAngle,
  views,
  children,
}: {
  count: AngleCount;
  options: AngleOption[];
  /** Angle of each extra view (three entries, whatever the count). */
  angles: string[];
  onAngle: (index: number, value: string) => void;
  /** The scene's extra views; null until the scene exists. */
  views: () => ExtraViews | null;
  children: ReactNode;
}) {
  const extra = Number(count) - 1;
  return (
    <div
      className={cn(
        "grid size-full gap-1",
        count === "2" && "grid-rows-2 landscape:grid-cols-2 landscape:grid-rows-1 md:grid-cols-2 md:grid-rows-1",
        count === "4" && "grid-cols-2 grid-rows-2",
      )}
    >
      <div className="relative min-h-0 min-w-0 overflow-hidden">{children}</div>
      {angles.slice(0, extra).map((angle, i) => (
        <Pane key={i} index={i} angle={angle} options={options} onAngle={onAngle} views={views} />
      ))}
    </div>
  );
}

function Pane({
  index,
  angle,
  options,
  onAngle,
  views,
}: {
  index: number;
  angle: string;
  options: AngleOption[];
  onAngle: (index: number, value: string) => void;
  views: () => ExtraViews | null;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  // Runs after every render on purpose: cheap, and it picks the scene up whenever it appears.
  useEffect(() => {
    if (canvas.current) views()?.set(index, canvas.current, angle);
  });
  const getViews = useRef(views);
  useEffect(() => {
    getViews.current = views;
  });
  useEffect(() => () => getViews.current()?.remove(index), [index]);

  const groups = [...new Set(options.map((o) => o.group ?? ""))];
  const label = options.find((o) => o.value === angle)?.label ?? "Angle";
  return (
    <div className="relative min-h-0 min-w-0 overflow-hidden rounded-lg bg-fill">
      <canvas ref={canvas} className="absolute inset-0 block size-full touch-none" role="img" aria-label={`${label}, view ${index + 2}`} />
      <select
        value={angle}
        onChange={(e) => onAngle(index, e.target.value)}
        aria-label={`Angle for view ${index + 2}`}
        className="absolute top-2 left-2 z-10 h-9 max-w-[calc(100%-1rem)] truncate rounded-full bg-elevated/90 px-3 text-xs font-medium text-fg shadow-sm ring-1 ring-border backdrop-blur"
      >
        {groups.map((g) => {
          const items = options.filter((o) => (o.group ?? "") === g).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ));
          return g ? (
            <optgroup key={g} label={g}>
              {items}
            </optgroup>
          ) : (
            items
          );
        })}
      </select>
    </div>
  );
}
