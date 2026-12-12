import type { InputHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
}

export function Input({ label, hint, id, className, ...props }: InputProps) {
  const input = (
    <input
      id={id}
      className={cn(
        "h-9 w-full rounded-lg border border-border bg-bg px-3 text-sm text-fg placeholder:text-subtle",
        "transition-colors focus:border-border-strong focus:outline-none",
        "disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
  if (!label) return input;
  return (
    <label htmlFor={id} className="block space-y-1.5">
      <span className="text-xs font-medium text-muted">{label}</span>
      {input}
      {hint && <span className="block text-[11px] text-subtle">{hint}</span>}
    </label>
  );
}
