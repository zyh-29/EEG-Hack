import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/state";

export function StatTile({
  label,
  icon,
  value,
  detail,
  loading = false,
}: {
  label: string;
  icon: ReactNode;
  value: ReactNode;
  detail?: ReactNode;
  loading?: boolean;
}) {
  return (
    <Card className="h-full p-4">
      <div className="flex items-center justify-between text-xs text-subtle">
        {label}
        <span className="text-subtle">{icon}</span>
      </div>
      <div className="mt-3 text-2xl font-semibold tracking-tight text-fg tabular-nums">
        {loading ? <Skeleton className="h-8 w-16" /> : value}
      </div>
      {detail && <div className="mt-1 text-[11px] text-subtle">{detail}</div>}
    </Card>
  );
}
