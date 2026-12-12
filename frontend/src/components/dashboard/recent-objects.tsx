import Link from "next/link";
import { formatRelative, titleCase } from "@/lib/format";
import { ObjectThumb } from "@/components/memory/object-thumb";
import type { RecallObject } from "@/types";

/** Everything Recall knows about, seen most recently first. */
export function RecentObjects({ objects }: { objects: RecallObject[] }) {
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
      {objects.map((o) => {
        const latest = o.latest_observation;
        return (
          <li key={o.id}>
            <Link href={`/search?q=${encodeURIComponent(o.name)}`} className="pressable block overflow-hidden rounded-2xl bg-surface shadow-card">
              <ObjectThumb observation={latest} />
              <span className="block px-3.5 py-3">
                <span className="block truncate text-sm font-semibold text-fg">{titleCase(o.name)}</span>
                <span className="block truncate text-xs text-subtle">{latest ? formatRelative(latest.observed_at) : "Not seen yet"}</span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
