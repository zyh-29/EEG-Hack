"use client";

import { useState } from "react";
import Link from "next/link";
import { Camera, Check, Pencil, Trash2 } from "lucide-react";
import { api } from "@/services/api";
import { cn } from "@/lib/cn";
import { formatRelative } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { PhotoKind, Shelf, StockStatus } from "@/types";
import { LowLevel } from "./low-level";

export const STATUS: Record<StockStatus, { label: string; tone: "success" | "warning" | "danger"; bar: string }> = {
  ok: { label: "In stock", tone: "success", bar: "bg-success" },
  low: { label: "Low", tone: "warning", bar: "bg-warning" },
  empty: { label: "Out of stock", tone: "danger", bar: "bg-danger" },
};

const NOTES: Partial<Record<Shelf["state"], string>> = {
  checking: "Measuring…",
  blocked: "Someone is in front of the shelf. Showing the last level.",
  view_changed: "The camera no longer sees this shelf. Point it back, or delete the shelf and add it again.",
  offline: "Camera offline. Showing the last level.",
  unavailable: "The recognition model isn't available, so levels aren't updated.",
};

export function ShelfCard({
  shelf,
  now,
  online,
  onChanged,
}: {
  shelf: Shelf;
  now: number;
  /** Its camera is sending pictures. */
  online: boolean;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<PhotoKind | "save" | "delete" | null>(null);
  const [editing, setEditing] = useState(false);
  const [retake, setRetake] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async (what: NonNullable<typeof busy>, fn: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
      await onChanged();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const setup = !shelf.has_full || !shelf.has_empty;
  const status = shelf.status ? STATUS[shelf.status] : null;
  const note = NOTES[shelf.state];

  return (
    <Card className="min-w-0 space-y-4 p-5">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold">{shelf.product}</h2>
          <p className="mt-0.5 truncate text-xs text-subtle">
            {shelf.camera_name ?? shelf.device_id}
            {shelf.checked_at && now > 0 && ` · checked ${formatRelative(shelf.checked_at, now)}`}
          </p>
        </div>
        {status && <Badge tone={status.tone}>{status.label}</Badge>}
        {setup && <Badge>Needs photos</Badge>}
      </div>

      {!setup && (
        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between text-xs text-subtle">
            <span className={cn("text-[2rem] leading-none font-bold tracking-tight tabular-nums", shelf.state === "live" ? "text-fg" : "text-muted")}>
              {shelf.level === null ? "–" : `${shelf.level}%`}
            </span>
            <span>low at {shelf.low_at}%</span>
          </div>
          <div
            className="relative h-2 rounded-full bg-fill"
            role="meter"
            aria-label={`${shelf.product} stock level`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={shelf.level ?? 0}
          >
            <div
              className={cn("h-full rounded-full transition-[width] duration-500", status?.bar ?? "bg-subtle", shelf.state !== "live" && "opacity-50")}
              style={{ width: `${shelf.level ?? 0}%` }}
            />
            <span className="absolute -top-0.5 h-3 w-px bg-fg/60" style={{ left: `${shelf.low_at}%` }} aria-hidden />
          </div>
          {note && <p className={cn("text-xs", shelf.state === "view_changed" ? "text-warning" : "text-subtle")}>{note}</p>}
        </div>
      )}

      {(setup || retake) && (
        <div className="space-y-2">
          <p className="text-xs text-muted">
            {setup
              ? "Two photos teach Recall this shelf: one full, one empty. Its own camera takes them."
              : "Arrange the shelf, then take the photo again."}
          </p>
          {!online ? (
            <p className="rounded-xl bg-fill px-3.5 py-2.5 text-xs text-muted">
              {shelf.camera_name ?? "Its camera"} is off. <Link href="/cameras" className="text-accent">Start it</Link> to take these photos.
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-3">
            {(["full", "empty"] as const).map((kind) => (
              <PhotoStep
                key={kind}
                shelf={shelf}
                kind={kind}
                busy={busy === kind}
                disabled={busy !== null || !online}
                onTake={() => act(kind, () => api.takeShelfPhoto(shelf.id, kind))}
              />
            ))}
          </div>
        </div>
      )}

      {editing && (
        <EditShelf
          shelf={shelf}
          saving={busy === "save"}
          onSave={async (values) => {
            if (await act("save", () => api.editShelf(shelf.id, values))) setEditing(false);
          }}
        />
      )}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}

      <div className="flex gap-1 border-t border-border pt-3">
        <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} aria-expanded={editing} onClick={() => setEditing((v) => !v)}>
          Edit
        </Button>
        {!setup && (
          <Button size="sm" variant="ghost" icon={<Camera className="size-3.5" />} aria-expanded={retake} onClick={() => setRetake((v) => !v)}>
            Photos
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          icon={<Trash2 className="size-3.5" />}
          aria-label={`Delete ${shelf.product}`}
          disabled={busy !== null}
          onClick={() => {
            if (window.confirm(`Delete "${shelf.product}" with its photos and history?`)) void act("delete", () => api.deleteShelf(shelf.id));
          }}
        />
      </div>
    </Card>
  );
}

function PhotoStep({
  shelf,
  kind,
  busy,
  disabled,
  onTake,
}: {
  shelf: Shelf;
  kind: PhotoKind;
  busy: boolean;
  disabled: boolean;
  onTake: () => Promise<boolean>;
}) {
  const done = kind === "full" ? shelf.has_full : shelf.has_empty;
  const [version, setVersion] = useState(0);
  return (
    <div className="flex flex-col gap-2">
      <div className="relative flex aspect-[5/2] items-center justify-center overflow-hidden rounded-xl bg-fill text-xs text-subtle">
        {done ? (
          // eslint-disable-next-line @next/next/no-img-element -- served by the API
          <img src={api.shelfPhotoUrl(shelf.id, kind, version)} alt={`${shelf.product}, ${kind}`} className="size-full object-cover" />
        ) : (
          `No ${kind} photo`
        )}
        {done && <Check className="absolute top-1 right-1 size-4 rounded-full bg-success p-0.5 text-black" aria-hidden />}
      </div>
      <Button
        size="sm"
        variant={done ? "secondary" : "primary"}
        loading={busy}
        disabled={disabled}
        onClick={async () => {
          if (await onTake()) setVersion((v) => v + 1); // show the new photo, not the cached one
        }}
      >
        {kind === "full" ? "It’s full now" : "It’s empty now"}
      </Button>
    </div>
  );
}

function EditShelf({
  shelf,
  saving,
  onSave,
}: {
  shelf: Shelf;
  saving: boolean;
  onSave: (values: { product: string; low_at: number }) => void;
}) {
  const [product, setProduct] = useState(shelf.product);
  const [lowAt, setLowAt] = useState(shelf.low_at);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ product: product.trim(), low_at: lowAt });
      }}
    >
      <Input id={`product-${shelf.id}`} label="Product" value={product} maxLength={80} onChange={(e) => setProduct(e.target.value)} />
      <LowLevel value={lowAt} onChange={setLowAt} />
      <Button type="submit" size="sm" variant="primary" loading={saving} disabled={!product.trim()}>
        Save
      </Button>
    </form>
  );
}
