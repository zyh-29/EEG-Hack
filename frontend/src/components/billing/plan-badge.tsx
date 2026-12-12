import { cn } from "@/lib/cn";
import type { TierId } from "@/types";

const STYLES: Record<TierId, string> = {
  free: "border-border bg-white/[0.04] text-muted",
  home: "border-accent/30 bg-accent/10 text-accent",
  pro: "border-warning/30 bg-warning/10 text-warning",
};

export function PlanBadge({ tier, name, className }: { tier: TierId; name: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-semibold leading-none",
        STYLES[tier],
        className,
      )}
    >
      {name}
    </span>
  );
}
