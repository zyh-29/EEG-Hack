import type { SpatialObservation } from "@/types";

/** Measurements from exactly the frame displayed beneath this overlay. */
export function LiveOverlay({ observations }: { observations: SpatialObservation[] }) {
  return (
    <div className="pointer-events-none absolute inset-0">
      {observations.map((o, i) => {
        return (
          <div
            key={`${o.label}-${i}`}
            className="absolute rounded-[3px] border-2 border-white/60"
            style={{
              left: `${o.bounding_box.x * 100}%`,
              top: `${o.bounding_box.y * 100}%`,
              width: `${o.bounding_box.width * 100}%`,
              height: `${o.bounding_box.height * 100}%`,
            }}
          >
            <span
              className="absolute -left-[2px] top-0 rounded-sm bg-black/70 px-1.5 py-px text-[10.5px] font-medium whitespace-nowrap text-white"
            >
              {o.label} {Math.round(o.confidence * 100)}%
            </span>
          </div>
        );
      })}
    </div>
  );
}
