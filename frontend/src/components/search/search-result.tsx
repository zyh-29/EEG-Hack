"use client";

import { useState } from "react";
import Link from "next/link";
import { Box, MapPin, Route } from "lucide-react";
import { formatConfidence, formatFull, titleCase } from "@/lib/format";
import { describePlace } from "@/lib/place";
import { Card, SectionTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { ItemPhoto } from "@/components/memory/item-photo";
import { ObservationList } from "@/components/memory/observation-list";
import { SourceBadge } from "@/components/memory/source-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CameraStatus } from "@/components/search/camera-status";
import { NotFound } from "@/components/search/not-found";
import { SightingCheck } from "@/components/search/sighting-check";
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

export function SearchResult({ result, onChanged }: { result: SearchResponse; onChanged: () => void | Promise<void> }) {
  const [enlarged, setEnlarged] = useState(false);
  if (!result.found) return <NotFound result={result} />;

  const item = result.object_name ?? "item";
  const name = titleCase(item);
  // The 3D space shows the present, and only while the camera that saw it is on.
  const in3d = !result.time_range && !!result.camera?.online;
  const spaceHref = `/space?find=${encodeURIComponent(item)}${result.camera ? `&camera=${encodeURIComponent(result.camera.device_id)}` : ""}`;

  return (
    <div className="animate-fade-in space-y-8">
      {/* Phones: the answer, then the picture. Computers: side by side. */}
      <Card className="grid overflow-hidden lg:grid-cols-[1.25fr_1fr] lg:grid-rows-[auto_1fr]">
        <div className="p-5 sm:p-6 lg:col-start-2 lg:pb-0">
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-[1.75rem] leading-tight font-bold tracking-tight">{name}</h2>
            <AlertToggle name={item} />
          </div>
          <p className="mt-2 text-base text-muted">{result.answer}</p>
          <div className="mt-3 flex flex-wrap gap-2 empty:hidden">
            {result.uncertain && <Badge tone="warning">Not sure</Badge>}
            {result.source && result.source !== "vision" && <SourceBadge source={result.source} />}
            {result.matched_by === "meaning" && <Badge tone="accent">Closest match</Badge>}
            {result.time_range && <Badge>{timeLabel(result.time_range)}</Badge>}
          </div>
        </div>

        <ItemPhoto
          key={result.image_url}
          src={result.image_url}
          name={item}
          box={result.bounding_box}
          className="aspect-[4/3] lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:aspect-auto lg:h-full lg:min-h-[30rem]"
        />

        <div className="flex flex-col gap-5 p-5 sm:p-6 lg:col-start-2">
          {result.observation_id && result.source !== "mock_demo" && (
            <SightingCheck
              key={result.observation_id}
              observationId={result.observation_id}
              name={item}
              unsure={result.uncertain}
              onChanged={onChanged}
            />
          )}

          <div className="flex flex-col gap-2.5 sm:flex-row lg:flex-col xl:flex-row">
            {in3d ? (
              <Link className="flex-1" href={spaceHref}>
                <Button variant="primary" className="w-full" tabIndex={-1} icon={<Box className="size-4" />}>
                  Show me where
                </Button>
              </Link>
            ) : (
              result.image_url && (
                <Button variant="primary" className="flex-1" icon={<MapPin className="size-4" />} onClick={() => setEnlarged(true)}>
                  Show me where
                </Button>
              )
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
            <Fact label="Place" value={result.place ?? "No place set"} />
            {result.nearby.length > 0 && <Fact label="Near" value={result.nearby.join(", ")} />}
            {!result.camera && result.camera_name && <Fact label="Camera" value={result.camera_name} />}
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

      <Dialog open={enlarged} onClose={() => setEnlarged(false)} title={`Where your ${item} ${result.uncertain ? "may be" : "last appeared"}`} className="md:max-w-3xl!">
        <div className="space-y-4 px-5 pb-6">
          <p className="text-sm text-muted">
            {[describePlace(result.location), result.nearby.length ? `near ${result.nearby.join(", ")}` : null, result.last_seen && formatFull(result.last_seen)]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <ItemPhoto src={result.image_url} name={item} box={result.bounding_box} startWhole className="h-[62dvh] rounded-2xl" />
          {!result.time_range && (result.camera || result.camera_name) && !in3d && (
            <p className="text-xs text-subtle">
              The camera that saw it is off. <Link href="/cameras" className="text-accent">Start it</Link> to look live or see the place in 3D.
            </p>
          )}
        </div>
      </Dialog>
    </div>
  );
}
