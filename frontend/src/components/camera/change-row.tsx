import type React from "react";
import { ArrowRight, LogIn, LogOut } from "lucide-react";
import { changeSummary } from "@/lib/frame-changes";
import type { ChangeEvent } from "@/types";

export const CHANGE_ICONS = {
  appeared: <LogIn className="size-3.5 text-success" />,
  moved: <ArrowRight className="size-3.5 text-accent" />,
  disappeared: <LogOut className="size-3.5 text-danger" />,
};

export function ChangeRow({
  change,
  className = "",
  children,
}: {
  change: ChangeEvent;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <li className={`animate-fade-in flex gap-3 ${className}`}>
      <span className="mt-0.5">{CHANGE_ICONS[change.kind]}</span>
      <div className="min-w-0 flex-1 text-xs">
        <p className="text-fg">
          <span className="font-medium">{change.object_name}</span>{" "}
          <span className="text-muted">{change.kind}</span>
        </p>
        <p className="mt-0.5 truncate text-subtle">{changeSummary(change)}</p>
      </div>
      {children}
    </li>
  );
}
