"use client";

import { useState } from "react";
import { Check, X } from "lucide-react";
import { api } from "@/services/api";
import { Button } from "@/components/ui/button";
import { FixLabel } from "@/components/memory/fix-label";

/** "keys", "glasses", but not "compass" or "bus". */
const isPlural = (name: string) => /[^sui]s$/i.test(name.trim());

/**
 * "Is this your wallet?" Yes keeps the sighting as certain. Not mine gives it its
 * real name (which Recall learns from) or removes it, so the answer falls back to
 * the sighting before.
 */
export function SightingCheck({
  observationId,
  name,
  unsure,
  onChanged,
}: {
  observationId: string;
  name: string;
  unsure: boolean;
  onChanged: () => void | Promise<void>;
}) {
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState<"yes" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = async (what: "yes" | "remove", fn: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save that");
    } finally {
      setBusy(null);
    }
  };

  if (wrong)
    return (
      <div className="animate-fade-in space-y-3">
        <FixLabel observation={{ id: observationId, object_name: name }} onFixed={async () => onChanged()} />
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" loading={busy === "remove"} onClick={() => void act("remove", () => api.removeSighting(observationId))}>
            Just forget this sighting
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setWrong(false)}>
            Cancel
          </Button>
        </div>
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      </div>
    );

  if (!unsure)
    return (
      <button type="button" onClick={() => setWrong(true)} className="min-h-8 self-start text-xs text-accent">
        Not your {name}?
      </button>
    );

  return (
    <div className="space-y-3 rounded-2xl bg-fill p-4">
      <p className="text-sm font-medium text-fg">{isPlural(name) ? "Are these" : "Is this"} your {name}?</p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="primary"
          icon={<Check className="size-4" />}
          loading={busy === "yes"}
          onClick={() => void act("yes", () => api.confirmSighting(observationId))}
        >
          Yes
        </Button>
        <Button size="sm" icon={<X className="size-4" />} disabled={busy !== null} onClick={() => setWrong(true)}>
          Not mine
        </Button>
      </div>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  );
}
