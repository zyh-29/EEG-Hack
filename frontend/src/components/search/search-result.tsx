import Link from "next/link";
import { Box, Clock, Gauge, MapPin, Route, SearchX } from "lucide-react";
import { formatConfidence, formatFull, titleCase } from "@/lib/format";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/state";
import { AnnotatedImage } from "@/components/memory/annotated-image";
import { ObservationList } from "@/components/memory/observation-list";
import { SourceBadge } from "@/components/memory/source-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CameraStatus } from "@/components/search/camera-status";
import { AlertToggle } from "@/components/ui/alert-toggle";
import type { SearchResponse, SearchTimeRange } from "@/types";

/** "yesterday" -> "Yesterday"; "2 hours ago" -> "As of 2 hours ago". */
function timeLabel(range: SearchTimeRange) {
  const text = range.kind === "as_of" ? `as of ${range.label}` : range.label;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function Fact({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="space-y-1">
      <dt className="flex items-center gap-1.5 text-[11px] text-subtle">
        {icon}
        {label}
      </dt>
      <dd className="text-sm text-fg">{value}</dd>
    </div>
  );
}

export function SearchResult({ result }: { result: SearchResponse }) {
  if (!result.found) {
    return (
      <Card className="animate-fade-in">
        <EmptyState
          icon={<SearchX className="size-4" />}
          title="No matching memories"
          description={result.answer}
        />
      </Card>
    );
  }

  return (
    <div className="animate-fade-in space-y-6">
      <Card className="overflow-hidden">
        <div className="grid gap-0 lg:grid-cols-[1.4fr_1fr]">
          <div className="border-b border-border p-4 lg:border-r lg:border-b-0">
            <AnnotatedImage
              src={result.image_url}
              alt={result.object_name ?? "Result"}
              annotations={
                result.bounding_box
                  ? [
                      {
                        id: "result",
                        label: result.object_name ?? "object",
                        box: result.bounding_box,
                        highlight: true,
                        demo: result.source === "mock_demo",
                      },
                    ]
                  : []
              }
            />
            {!result.bounding_box && (
              <p className="mt-2 text-[11px] text-subtle">
                No bounding box recorded: this sighting was labeled manually for the whole frame.
              </p>
            )}
          </div>
          <div className="flex flex-col gap-5 p-5">
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold tracking-tight">{titleCase(result.object_name ?? "")}</h2>
                {result.source && <SourceBadge source={result.source} />}
                {result.matched_by === "meaning" && <Badge tone="accent">Matched by meaning</Badge>}
                {result.time_range && (
                  <Badge>{timeLabel(result.time_range)}</Badge>
                )}
                {result.object_name && (
                  <span className="ml-auto">
                    <AlertToggle name={result.object_name} />
                  </span>
                )}
              </div>
              <p className="text-sm leading-relaxed text-muted">{result.answer}</p>
            </div>
            {result.camera && <CameraStatus camera={result.camera} />}
            <dl className="grid grid-cols-2 gap-4 border-t border-border pt-4">
              {result.last_seen && (
                <Fact icon={<Clock className="size-3" />} label="Last seen" value={formatFull(result.last_seen)} />
              )}
              <Fact
                icon={<MapPin className="size-3" />}
                label="Location"
                value={result.location ?? "Not recorded"}
              />
              {result.confidence !== null && (
                <Fact
                  icon={<Gauge className="size-3" />}
                  label="Confidence"
                  value={formatConfidence(result.confidence)}
                />
              )}
            </dl>
            {/* The 3D space shows the present, so not for "where was it yesterday". */}
            {result.object_name && !result.time_range && (
              <Link
                href={`/space?find=${encodeURIComponent(result.object_name)}${result.camera ? `&camera=${encodeURIComponent(result.camera.device_id)}` : ""}`}
              >
                <Button variant="primary" size="sm" icon={<Box className="size-3.5" />}>
                  Show me where
                </Button>
              </Link>
            )}
            {result.object_id && (
              <Link
                href={`/journey?item=${result.object_id}`}
                className="flex items-center gap-1.5 self-start text-xs text-muted transition-colors hover:text-fg"
              >
                <Route className="size-3.5" /> See its journey
              </Link>
            )}
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader
          title="Previous sightings"
          description={
            result.related_observations.length
              ? `${result.related_observations.length} earlier observation${result.related_observations.length === 1 ? "" : "s"}`
              : undefined
          }
        />
        <div className="p-3">
          {result.related_observations.length ? (
            <ObservationList observations={result.related_observations} />
          ) : (
            <p className="px-2 py-4 text-xs text-subtle">This is the only sighting so far.</p>
          )}
        </div>
      </Card>
    </div>
  );
}
