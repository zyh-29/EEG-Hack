import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/** Pick one of a few views. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string;
  options: { value: T; label: string; icon?: ReactNode }[];
  value: T;
  onChange: (v: T) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn("flex max-w-full overflow-x-auto rounded-full bg-fill p-0.5 no-scrollbar", className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            "flex min-h-9 flex-1 items-center focus-visible:-outline-offset-2! justify-center gap-1.5 rounded-full px-3.5 text-xs font-medium whitespace-nowrap transition-colors",
            o.value === value ? "bg-selected text-fg shadow-sm" : "text-muted hover:text-fg",
          )}
        >
          {o.icon}
          <span className="max-w-32 truncate">{o.label}</span>
        </button>
      ))}
    </div>
  );
}
