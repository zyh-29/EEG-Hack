import Link from "next/link";
import { Box, Route, SearchX } from "lucide-react";
import { formatConfidence, formatFull, titleCase } from "@/lib/format";
import { Card, SectionTitle } from "@/components/ui/card";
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

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-6 py-2.5">
      <dt className="shrink-0 text-subtle">{label}</dt>
      <dd className="text-right text-fg">{value}</dd>
    </div>
  );
}

export function SearchResult({ result }: { result: SearchResponse }) {
  if (!result.found) {
    return (
      <Card className="animate-fade-in">
        <EmptyState
          icon={<SearchX className="size-4" />}
          title="Not seen yet"
          description={result.answer}
        />
      </Card>
    );
  }

  const name = titleCase(result.object_name ?? "");
  return (
    <div className="animate-fade-in space-y-8">
      <Card className="overflow-hidden lg:grid lg:grid-cols-[1.25fr_1fr]">
        {/* The whole picture, but never so tall that the answer is off the screen. */}
        <div className="flex items-center justify-center bg-fill">
          <AnnotatedImage
            src={result.image_url}
            alt={result.object_name ?? "Result"}
            className="max-h-[46dvh] w-fit rounded-none! lg:max-h-[70dvh] [&>img]:max-h-[46dvh] [&>img]:w-auto lg:[&>img]:max-h-[70dvh]"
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
        </div>
        <div className="flex flex-col gap-5 p-5 sm:p-6">
          <div>
            <div className="flex items-start justify-between gap-3">
              <h2 className="text-[1.75rem] leading-tight font-bold tracking-tight">{name}</h2>
              {result.object_name && <AlertToggle name={result.object_name} />}
            </div>
            <p className="mt-2 text-base text-muted">{result.answer}</p>
            <div className="mt-3 flex flex-wrap gap-2 empty:hidden">
              {result.source && result.source !== "vision" && <SourceBadge source={result.source} />}
              {result.matched_by === "meaning" && <Badge tone="accent">Closest match</Badge>}
              {result.time_range && <Badge>{timeLabel(result.time_range)}</Badge>}
            </div>
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row lg:flex-col xl:flex-row">
            {/* The 3D space shows the present, so not for "where was it yesterday". */}
            {result.object_name && !result.time_range && (
              <Link
                className="flex-1"
                href={`/space?find=${encodeURIComponent(result.object_name)}${result.camera ? `&camera=${encodeURIComponent(result.camera.device_id)}` : ""}`}
              >
                <Button variant="primary" className="w-full" tabIndex={-1} icon={<Box className="size-4" />}>
                  Show me where
                </Button>
              </Link>
            )}
            {result.object_id && (
              <Link className="flex-1" href={`/journey?item=${result.object_id}`}>
                <Button className="w-full" tabIndex={-1} icon={<Route className="size-4" />}>
                  See its journey
                </Button>
              </Link>
            )}
          </div>

          {result.camera && <CameraStatus camera={result.camera} />}

          <dl className="mt-auto divide-y divide-border border-t border-border text-sm">
            {result.last_seen && <Fact label="Last seen" value={formatFull(result.last_seen)} />}
            <Fact label="Place" value={result.location ?? "Not recorded"} />
            {result.confidence !== null && <Fact label="How sure" value={formatConfidence(result.confidence)} />}
          </dl>
        </div>
      </Card>

      {result.related_observations.length > 0 && (
        <section>
          <SectionTitle title="Seen before" />
          <Card className="p-3">
            <ObservationList observations={result.related_observations} />
          </Card>
        </section>
      )}
    </div>
  );
}
