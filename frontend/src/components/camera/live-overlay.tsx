import type { SpatialObservation } from "@/types";

const SURE = 0.25; // weaker guesses only clutter the picture

/** What was found in exactly the picture beneath: outlines only, the names are
 * listed next to it. */
export function LiveOverlay({ observations }: { observations: SpatialObservation[] }) {
  return (
    <div className="pointer-events-none absolute inset-0">
      {observations
        .filter((o) => o.confidence >= SURE)
        .map((o, i) => (
          <div
            key={`${o.label}-${i}`}
            title={o.label}
            className="absolute rounded-md border-[1.5px] border-white/80 shadow-[0_0_0_0.5px_rgb(0_0_0/0.35)]"
            style={{
              left: `${o.bounding_box.x * 100}%`,
              top: `${o.bounding_box.y * 100}%`,
              width: `${o.bounding_box.width * 100}%`,
              height: `${o.bounding_box.height * 100}%`,
            }}
          />
        ))}
    </div>
  );
}
