import Link from "next/link";
import { Box, MapPin } from "lucide-react";
import { formatRelative } from "@/lib/format";
import { EmptyState } from "@/components/ui/state";
import type { RecallObject } from "@/types";

export function RecentObjects({ objects }: { objects: RecallObject[] }) {
  if (!objects.length) {
    return (
      <EmptyState
        icon={<Box className="size-4" />}
        title="No objects yet"
        description="Start a camera in Watch mode (or capture a frame) and detected items will show up here."
      />
    );
  }
  return (
    <ul className="divide-y divide-border">
      {objects.map((o) => {
        const latest = o.latest_observation;
        return (
          <li key={o.id}>
            <Link
              href={`/journey?item=${o.id}`}
              className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-white/[0.03]"
            >
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-elevated text-subtle">
                <Box className="size-3.5" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-fg">{o.name}</p>
                <p className="flex items-center gap-1 truncate text-xs text-subtle">
                  <MapPin className="size-3 shrink-0" />
                  {latest?.location_description ?? "Location not recorded"}
                </p>
              </div>
              <div className="text-right">
                <p className="text-xs text-muted">{latest ? formatRelative(latest.observed_at) : "never"}</p>
                <p className="font-mono text-[11px] text-subtle">
                  {o.observation_count} sighting{o.observation_count === 1 ? "" : "s"}
                </p>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
