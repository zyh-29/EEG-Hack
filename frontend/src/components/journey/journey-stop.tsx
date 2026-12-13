import { Cctv, Hand, LogOut } from "lucide-react";
import { cn } from "@/lib/cn";
import { dayKey, duration, stopEnd } from "@/lib/journey";
import { formatDateTime } from "@/lib/format";
import { describePlace } from "@/lib/place";
import { AnnotatedImage } from "@/components/memory/annotated-image";
import { SourceBadge } from "@/components/memory/source-badge";
import { Badge } from "@/components/ui/badge";
import type { JourneyStop } from "@/types";

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** One place the item stayed, plus the unseen gap before the next one. */
export function JourneyStopRow({
  stop,
  name,
  next,
  latest,
  onOpen,
}: {
  stop: JourneyStop;
  name: string;
  next?: JourneyStop;
  /** Where the item was seen most recently. */
  latest: boolean;
  onOpen: () => void;
}) {
  const start = new Date(stop.first_seen);
  const end = stopEnd(stop);
  const stayed = duration(stop.first_seen, end);
  // Overnight stops need the date on the end time.
  const endText = dayKey(end) === dayKey(stop.first_seen) ? clock.format(new Date(end)) : formatDateTime(end);
  const gap = next && stop.left_at ? duration(stop.left_at, next.first_seen) : null;
  const { observation } = stop;
  const place = describePlace(stop.location);

  return (
    <li className="relative animate-fade-in pb-6 pl-7 last:pb-0">
      {next && <span aria-hidden className="absolute top-2 bottom-[-8px] left-[5px] w-px bg-border" />}
      <span
        aria-hidden
        className={cn(
          "absolute top-1.5 left-0 size-[11px] rounded-full border",
          latest && !stop.left_at ? "border-accent bg-accent" : "border-border-strong bg-surface",
        )}
      />
      <div className="grid grid-cols-[112px_1fr] gap-3 rounded-2xl bg-surface p-3 shadow-card sm:grid-cols-[180px_1fr] sm:gap-4">
        <button
          type="button"
          onClick={onOpen}
          aria-label={`Open the memory of ${name} at ${place ?? "an unrecorded place"}`}
          className="self-start rounded-lg text-left"
        >
          <AnnotatedImage
            key={observation.image_url}
            src={observation.image_url}
            alt={`${name}, ${formatDateTime(observation.observed_at)}`}
            annotations={
              observation.bounding_box
                ? [
                    {
                      id: observation.id,
                      label: name,
                      box: observation.bounding_box,
                      highlight: true,
                      demo: observation.source === "mock_demo",
                    },
                  ]
                : []
            }
          />
        </button>
        <div className="min-w-0 space-y-2 py-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold text-fg">{place ?? "No place set"}</p>
            {latest && (
              <Badge tone={stop.left_at ? "neutral" : "accent"}>{stop.left_at ? "Last place" : "Last seen here"}</Badge>
            )}
            {observation.source !== "vision" && <SourceBadge source={observation.source} />}
          </div>
          <p className="text-xs text-muted">
            <time dateTime={stop.first_seen}>{clock.format(start)}</time>
            {stayed && (
              <>
                {" – "}
                <time dateTime={end}>{endText}</time> <span className="text-subtle">({stayed})</span>
              </>
            )}
          </p>
          <p className="flex items-center gap-1.5 text-xs text-subtle">
            {stop.device_id ? <Cctv className="size-3.5" /> : <Hand className="size-3.5" />}
            {stop.device_id ? (stop.camera_name ?? "Unnamed camera") : "Saved by you"}
            {stop.sightings > 1 && ` · ${stop.sightings} sightings`}
          </p>
          {observation.nearby_objects.length > 0 && (
            <p className="text-xs text-subtle">Near {observation.nearby_objects.join(", ")}</p>
          )}
          {stop.left_at && (
            <p className="flex items-center gap-1.5 text-xs text-muted">
              <LogOut className="size-3.5 text-danger" /> Gone by {endText}
              {gap && `, seen again ${gap} later`}
            </p>
          )}
        </div>
      </div>
    </li>
  );
}
