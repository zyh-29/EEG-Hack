import { ArrowRight, LogIn, LogOut, Sparkles } from "lucide-react";
import { formatDateTime } from "@/lib/format";
import { EmptyState } from "@/components/ui/state";
import type { LoggedChange } from "@/hooks/use-watch";

const ICONS = {
  appeared: <LogIn className="size-3.5 text-success" />,
  moved: <ArrowRight className="size-3.5 text-accent" />,
  disappeared: <LogOut className="size-3.5 text-danger" />,
};

export function ChangeLog({ entries }: { entries: LoggedChange[] }) {
  if (!entries.length) {
    return (
      <EmptyState
        title="No changes yet"
        description="The first analysis saves a baseline of what's in view. After that, only objects that appear, move or disappear are recorded."
      />
    );
  }
  return (
    <ul className="divide-y divide-border">
      {entries.map((e) => (
        <li key={e.id} className="animate-fade-in flex gap-3 px-4 py-2.5">
          <span className="mt-0.5">{ICONS[e.kind]}</span>
          <div className="min-w-0 flex-1 text-xs">
            <p className="text-fg">
              <span className="font-medium">{e.object_name}</span>{" "}
              <span className="text-muted">{e.kind}</span>
            </p>
            <p className="mt-0.5 truncate text-subtle">
              {e.kind === "moved" && `${e.previous_location} → ${e.location}`}
              {e.kind === "appeared" && e.location}
              {e.kind === "disappeared" && `was ${e.previous_location}`}
            </p>
          </div>
          <div className="flex flex-col items-end gap-1">
            <span className="font-mono text-[10.5px] text-subtle">{formatDateTime(e.at)}</span>
            {e.enrichment === "queued" && (
              <span className="flex items-center gap-1 text-[10px] text-accent" title="Claude is refining the location wording">
                <Sparkles className="size-2.5" /> Claude
              </span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
