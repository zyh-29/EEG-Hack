"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Construction } from "lucide-react";
import { ApiError } from "@/services/api";
import { usePlan } from "@/hooks/use-plan";
import { Card } from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import type { PlaceholderFeature } from "@/types";
import { Locked } from "./locked";

/** Loads a plan-gated feature; shows a lock (with upgrade link) if the plan lacks it. */
export function GatedFeature({
  title,
  load,
  children,
}: {
  title: string;
  load: () => Promise<PlaceholderFeature>;
  children?: (data: PlaceholderFeature) => ReactNode;
}) {
  const { status } = usePlan();
  const tier = status?.plan?.id;
  const [data, setData] = useState<PlaceholderFeature | null>(null);
  const [locked, setLocked] = useState<ApiError | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    load()
      .then((d) => {
        if (!alive) return;
        setData(d);
        setLocked(null);
      })
      .catch((e) => {
        if (!alive) return;
        if (e instanceof ApiError && e.isUpgrade) setLocked(e);
        else setError(e instanceof Error ? e.message : "Failed to load");
      });
    return () => {
      alive = false;
    };
  }, [load, tier]);

  if (locked) return <Locked title={`${title} is locked`} message={locked.message} tier={locked.requiredTier} />;
  if (error) return <ErrorState message={error} />;
  if (!data) return <LoadingState />;
  return (
    <div className="space-y-6">
      <Card>
        <EmptyState icon={<Construction className="size-4" />} title={`${title}: coming soon`} description={data.message} />
      </Card>
      {children?.(data)}
    </div>
  );
}
