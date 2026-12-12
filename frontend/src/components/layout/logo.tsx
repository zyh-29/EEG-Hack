import { cn } from "@/lib/cn";

/** A lens with a point of focus; the same mark as the app icon. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" aria-hidden className={cn("size-7", className)}>
      <rect width="100" height="100" rx="23" fill="#0071e3" />
      <circle cx="50" cy="50" r="25" fill="none" stroke="#fff" strokeWidth="7.5" />
      <circle cx="50" cy="50" r="9" fill="#fff" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <LogoMark />
      <span className="text-base font-semibold tracking-tight text-fg">Recall</span>
    </span>
  );
}
