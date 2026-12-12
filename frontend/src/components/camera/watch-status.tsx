import { Badge } from "@/components/ui/badge";
import type { WatchPhase } from "@/types";

const PHASES: Record<WatchPhase, { label: string; tone: "neutral" | "accent" | "success" | "warning" }> = {
  baseline: { label: "Baseline saved", tone: "success" },
  idle: { label: "Watching", tone: "neutral" },
  motion: { label: "Motion", tone: "warning" },
  settling: { label: "Settling", tone: "warning" },
  analyzed: { label: "Analyzed", tone: "accent" },
  busy: { label: "Analyzing", tone: "accent" },
};

export function PhaseBadge({ phase }: { phase: WatchPhase | null }) {
  if (!phase) return null;
  const p = PHASES[phase];
  return <Badge tone={p.tone}>{p.label}</Badge>;
}

/** Motion level vs. the backend trigger threshold (default 6). */
export function MotionMeter({ value, threshold = 6 }: { value: number; threshold?: number }) {
  const pct = Math.min(100, (value / (threshold * 3)) * 100);
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-[11px] text-subtle">
        <span>Motion</span>
        <span className="font-mono">{value.toFixed(1)}</span>
      </div>
      <div className="relative h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
        <div
          className={`h-full rounded-full transition-all duration-300 ${value > threshold ? "bg-warning" : "bg-muted/50"}`}
          style={{ width: `${pct}%` }}
        />
        <div className="absolute inset-y-0 w-px bg-white/40" style={{ left: `${100 / 3}%` }} title="trigger threshold" />
      </div>
    </div>
  );
}
