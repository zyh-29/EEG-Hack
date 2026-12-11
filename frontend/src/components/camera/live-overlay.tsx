import { cn } from "@/lib/cn";
import type { TrackedObject } from "@/types";

/** Bounding boxes of currently tracked objects, drawn over the live video. */
export function LiveOverlay({ scene, highlight }: { scene: TrackedObject[]; highlight: Set<string> }) {
  return (
    <div className="pointer-events-none absolute inset-0">
      {scene.map((o, i) => {
        const hot = highlight.has(o.name);
        return (
          <div
            key={`${o.name}-${i}`}
            className={cn(
              "absolute rounded-[3px] border-2 transition-all duration-500",
              hot ? "border-accent" : "border-white/60",
            )}
            style={{
              left: `${o.bounding_box.x * 100}%`,
              top: `${o.bounding_box.y * 100}%`,
              width: `${o.bounding_box.width * 100}%`,
              height: `${o.bounding_box.height * 100}%`,
            }}
          >
            <span
              className={cn(
                "absolute -top-[20px] left-[-2px] rounded-sm px-1.5 py-px text-[10.5px] font-medium whitespace-nowrap",
                hot ? "bg-accent text-bg" : "bg-white/80 text-bg",
              )}
            >
              {o.name} {Math.round(o.confidence * 100)}%
            </span>
          </div>
        );
      })}
    </div>
  );
}
