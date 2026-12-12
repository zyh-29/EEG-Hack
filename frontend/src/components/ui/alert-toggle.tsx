"use client";

import { Bell, BellRing } from "lucide-react";
import { useAlerts } from "@/hooks/use-alerts";
import { Button } from "@/components/ui/button";

/** "Alert me if it moves or disappears" for one item name. */
export function AlertToggle({ name, compact = false }: { name: string; compact?: boolean }) {
  const { isWatched, toggle } = useAlerts();
  const on = isWatched(name);
  return (
    <Button
      size="sm"
      variant={on ? "primary" : "ghost"}
      icon={on ? <BellRing className="size-3.5" /> : <Bell className="size-3.5" />}
      onClick={() => void toggle(name)}
      aria-pressed={on}
      title={on ? `Alerts on: you'll be told if your ${name} moves or disappears` : `Alert me if my ${name} moves or disappears`}
    >
      {compact ? null : on ? "Alerting" : "Alert me"}
    </Button>
  );
}
