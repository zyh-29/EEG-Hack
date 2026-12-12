import { cn } from "@/lib/cn";

/** Placeholder mark: a lens ring with a recall point. Swap for final brand assets. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden className={cn("size-6", className)}>
      <rect x="0.5" y="0.5" width="23" height="23" rx="6.5" className="fill-elevated stroke-border-strong" />
      <circle cx="12" cy="12" r="6" className="stroke-fg" strokeWidth="1.75" />
      <circle cx="12" cy="12" r="2" className="fill-accent" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <LogoMark />
      <span className="text-[15px] font-semibold tracking-tight text-fg">Recall</span>
    </span>
  );
}
