import { MapPin } from "lucide-react";
import { formatConfidence, formatFull } from "@/lib/format";
import type { Observation } from "@/types";
import { SourceBadge } from "./source-badge";

/** Vertical timeline of sightings. */
export function ObservationList({
  observations,
  onSelect,
  selectedId,
}: {
  observations: Observation[];
  onSelect?: (o: Observation) => void;
  selectedId?: string;
}) {
  return (
    <ol className="relative space-y-1 before:absolute before:top-2 before:bottom-2 before:left-[7px] before:w-px before:bg-border">
      {observations.map((o) => {
        const Comp = onSelect ? "button" : "div";
        return (
          <li key={o.id} className="relative pl-6">
            <span
              className={`absolute top-3 left-[3px] size-[9px] rounded-full border ${
                o.id === selectedId ? "border-accent bg-accent" : "border-border-strong bg-surface"
              }`}
            />
            <Comp
              {...(onSelect ? { onClick: () => onSelect(o), type: "button" as const } : {})}
              className={`w-full rounded-lg px-3 py-2 text-left transition-colors ${
                onSelect ? "hover:bg-white/[0.04]" : ""
              } ${o.id === selectedId ? "bg-white/[0.05]" : ""}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-fg">{o.object_name ?? "Unknown object"}</span>
                <SourceBadge source={o.source} />
                <span className="ml-auto font-mono text-[11px] text-subtle">{formatConfidence(o.confidence)}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-subtle">
                <span className="font-mono">{formatFull(o.observed_at)}</span>
                {o.location_description && (
                  <span className="flex items-center gap-1">
                    <MapPin className="size-3" />
                    {o.location_description}
                  </span>
                )}
                {o.nearby_objects.length > 0 && <span>near {o.nearby_objects.join(", ")}</span>}
              </div>
            </Comp>
          </li>
        );
      })}
    </ol>
  );
}
