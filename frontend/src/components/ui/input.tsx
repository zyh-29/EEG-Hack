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
        "h-11 w-full rounded-xl border border-transparent bg-fill px-3.5 text-sm text-fg placeholder:text-subtle",
        "transition-colors focus:border-accent focus:outline-none",
        "disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
  if (!label) return input;
  return (
    <label htmlFor={id} className="block space-y-1.5">
      <span className="text-xs text-muted">{label}</span>
      {input}
      {hint && <span className="block text-[12px] text-subtle">{hint}</span>}
    </label>
  );
}
