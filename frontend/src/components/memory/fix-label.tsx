"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Check, Tag } from "lucide-react";
import { api } from "@/services/api";
import { Button } from "@/components/ui/button";
import type { Observation } from "@/types";

/**
 * "This is my …": relabel a sighting the detector got wrong. The crop is also
 * kept as a reference photo, so Recall recognizes the item next time.
 */
export function FixLabel({ observation, onFixed }: { observation: Pick<Observation, "id" | "object_name">; onFixed: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [known, setKnown] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .listItems()
      .then((l) => alive && setKnown(l.items.map((i) => i.name)))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const value = name.trim().toLowerCase();
    if (!value) return;
    setSaving(true);
    setError(null);
    try {
      await api.itemFromObservation(observation.id, value);
      setDone(value);
      setName("");
      await onFixed();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not fix the label");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-2 rounded-xl bg-fill p-4">
      <p className="flex items-center gap-1.5 text-xs text-muted">
        <Tag className="size-3.5 shrink-0" />
        Wrong label? This &ldquo;{observation.object_name}&rdquo; is actually my…
      </p>
      <div className="flex gap-2">
        <input
          list={`items-${observation.id}`}
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. airpods"
          aria-label="Correct item name"
          className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-surface px-2.5 text-sm text-fg outline-none placeholder:text-subtle focus:border-border-strong"
        />
        <datalist id={`items-${observation.id}`}>
          {known.map((k) => (
            <option key={k} value={k} />
          ))}
        </datalist>
        <Button type="submit" size="sm" variant="primary" loading={saving} disabled={!name.trim()}>
          Save
        </Button>
      </div>
      {done && (
        <p className="flex items-center gap-1 text-[12px] text-success">
          <Check className="size-3" /> Saved as {done}. Recall will recognize it next time.
        </p>
      )}
      {error && <p className="text-[12px] text-danger">{error}</p>}
    </form>
  );
}
