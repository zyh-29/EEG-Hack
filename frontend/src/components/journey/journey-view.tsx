"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, Route } from "lucide-react";
import { api } from "@/services/api";
import { cn } from "@/lib/cn";
import { titleCase } from "@/lib/format";
import { dayLabel, journeyDays, latestStop, onDay } from "@/lib/journey";
import { PageHeader } from "@/components/layout/page-header";
import { MemoryDetail } from "@/components/memory/memory-detail";
import { AlertToggle } from "@/components/ui/alert-toggle";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { JourneyStopRow } from "./journey-stop";
import type { Frame, ObjectJourney } from "@/types";

const REFRESH_MS = 10_000;

export function JourneyView() {
  const id = useSearchParams().get("item");
  if (!id) {
    return (
      <EmptyState
        icon={<Route className="size-4" />}
        title="No item chosen"
        description="Pick an item on the dashboard, or search for it and choose See its journey."
      />
    );
  }
  return <Journey key={id} id={id} />;
}

function Journey({ id }: { id: string }) {
  const [journey, setJourney] = useState<ObjectJourney | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const [memory, setMemory] = useState<Frame | null>(null);

  const load = useCallback(async () => {
    try {
      setJourney(await api.getObjectJourney(id));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the journey");
    }
  }, [id]);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const poll = setInterval(load, REFRESH_MS); // follow the item while the page is open
    return () => {
      clearTimeout(first);
      clearInterval(poll);
    };
  }, [load]);

  const openMemory = async (frameId: string) => {
    try {
      setMemory(await api.getMemory(frameId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open the memory");
    }
  };

  const days = journey ? journeyDays(journey.stops) : [];
  const day = pickedDay && days.includes(pickedDay) ? pickedDay : days[0];
  const stops = journey && day ? journey.stops.filter((s) => onDay(s, day)) : [];
  const lookAlikes = stops.some((s) => s.look_alikes > 0);
  const latestId = journey ? latestStop(journey.stops)?.id : undefined;
  const name = journey?.object.name;

  return (
    <div className="mx-auto max-w-3xl">
      <Link
        href="/"
        className="mb-4 inline-flex items-center gap-1.5 text-xs text-subtle transition-colors hover:text-fg"
      >
        <ArrowLeft className="size-3.5" /> Dashboard
      </Link>
      <PageHeader
        title={name ? `${titleCase(name)}: journey` : "Journey"}
        description="Where your cameras saw it, in order."
        actions={name && <AlertToggle name={name} />}
      />

      {error && <ErrorState message={error} onRetry={load} className="mb-4" />}
      {!journey && !error && <LoadingState label="Loading journey" />}

      {journey && !journey.stops.length && (
        <EmptyState
          icon={<Route className="size-4" />}
          title="No stops yet"
          description="When a camera sees this item, the places it stays will show up here."
        />
      )}

      {days.length > 1 && (
        <div role="group" aria-label="Day" className="mb-6 flex gap-1.5 overflow-x-auto pb-1">
          {days.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={d === day}
              onClick={() => setPickedDay(d)}
              className={cn(
                "shrink-0 rounded-lg border px-3 py-1.5 text-xs transition-colors",
                d === day
                  ? "border-border-strong bg-white/[0.08] text-fg"
                  : "border-border text-muted hover:border-border-strong hover:text-fg",
              )}
            >
              {dayLabel(d)}
            </button>
          ))}
        </div>
      )}

      {journey && day && stops.length > 0 && (
        <>
          <p className="mb-4 text-xs text-subtle">
            {dayLabel(day)}: {stops.length} stop{stops.length === 1 ? "" : "s"}
          </p>
          <ol>
            {stops.map((stop, i) => (
              <JourneyStopRow
                key={stop.id}
                stop={stop}
                name={journey.object.name}
                next={stops[i + 1]}
                latest={stop.id === latestId}
                onOpen={() => openMemory(stop.observation.frame_id)}
              />
            ))}
          </ol>
          {lookAlikes && (
            <p className="mt-4 text-xs leading-relaxed text-subtle">
              Some pictures show more than one {journey.object.name}, and Recall can&apos;t tell them apart. Add yours
              in <Link href="/items" className="text-muted underline hover:text-fg">My items</Link> under its own name
              to follow just that one.
            </p>
          )}
        </>
      )}

      <MemoryDetail
        frame={memory}
        onClose={() => setMemory(null)}
        onDeleted={load}
        onUpdated={(frame) => {
          setMemory(frame);
          load();
        }}
      />
    </div>
  );
}
