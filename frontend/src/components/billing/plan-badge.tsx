import { cn } from "@/lib/cn";
import type { TierId } from "@/types";

const STYLES: Record<TierId, string> = {
  free: "bg-fill text-muted",
  trial: "bg-success/12 text-success",
  home: "bg-accent/12 text-accent",
  pro: "bg-warning/12 text-warning",
};

export function PlanBadge({ tier, name, className }: { tier: TierId; name: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-1 text-[12px] font-semibold leading-none",
        STYLES[tier],
        className,
      )}
    >
      {name}
    </span>
  );
}
