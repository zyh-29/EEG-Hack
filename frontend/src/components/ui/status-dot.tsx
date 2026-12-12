import { cn } from "@/lib/cn";

export type DotTone = "success" | "warning" | "danger" | "neutral";

const tones: Record<DotTone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  neutral: "bg-subtle",
};

export function StatusDot({ tone, pulse = false }: { tone: DotTone; pulse?: boolean }) {
  return (
    <span className="relative inline-flex size-2 shrink-0">
      {pulse && (
        <span className={cn("absolute inset-0 animate-ping rounded-full opacity-50", tones[tone])} />
      )}
      <span className={cn("relative inline-flex size-2 rounded-full", tones[tone])} />
    </span>
  );
}
