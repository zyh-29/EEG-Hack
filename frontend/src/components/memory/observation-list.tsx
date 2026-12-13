import { MapPin } from "lucide-react";
import { formatConfidence, formatFull } from "@/lib/format";
import { describePlace, isUnsure } from "@/lib/place";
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
        const place = describePlace(o.location_description);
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
                onSelect ? "hover:bg-fill" : ""
              } ${o.id === selectedId ? "bg-fill" : ""}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 text-sm text-fg wrap-break-word">{o.object_name ?? "Unknown object"}</span>
                {o.source !== "vision" && <SourceBadge source={o.source} />}
                <span className="ml-auto text-[12px] text-subtle">
                  {isUnsure(o) && "Not sure, "}
                  {formatConfidence(o.confidence)}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-subtle">
                <span >{formatFull(o.observed_at)}</span>
                {place && (
                  <span className="flex items-center gap-1">
                    <MapPin className="size-3 shrink-0" />
                    {place}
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
