import type React from "react";
import { ArrowRight, LogIn, LogOut } from "lucide-react";
import { formatDateTime } from "@/lib/format";
import { changeSummary } from "@/lib/frame-changes";
import { EmptyState } from "@/components/ui/state";
import type { LoggedChange } from "@/hooks/use-watch";
import type { ChangeEvent } from "@/types";

export const CHANGE_ICONS = {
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
        <ChangeRow key={e.id} change={e} className="px-4 py-2.5">
          <span className="font-mono text-[10.5px] text-subtle">{formatDateTime(e.at)}</span>
        </ChangeRow>
      ))}
    </ul>
  );
}

export function ChangeRow({
  change,
  className = "",
  children,
}: {
  change: ChangeEvent;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <li className={`animate-fade-in flex gap-3 ${className}`}>
      <span className="mt-0.5">{CHANGE_ICONS[change.kind]}</span>
      <div className="min-w-0 flex-1 text-xs">
        <p className="text-fg">
          <span className="font-medium">{change.object_name}</span>{" "}
          <span className="text-muted">{change.kind}</span>
        </p>
        <p className="mt-0.5 truncate text-subtle">{changeSummary(change)}</p>
      </div>
      {children}
    </li>
  );
}
