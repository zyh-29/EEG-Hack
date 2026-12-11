import { Badge } from "@/components/ui/badge";
import type { ObservationSource } from "@/types";

export function SourceBadge({ source }: { source: ObservationSource }) {
  if (source === "mock_demo") return <Badge tone="warning">Demo data</Badge>;
  if (source === "manual") return <Badge>Manual label</Badge>;
  return <Badge tone="accent">Vision</Badge>;
}
