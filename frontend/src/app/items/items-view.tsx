"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { Camera, ImagePlus, Plus, Sparkles, Trash2, X } from "lucide-react";
import { api } from "@/services/api";
import { useCamera } from "@/hooks/use-camera";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { cn } from "@/lib/cn";
import { titleCase } from "@/lib/format";
import { AlertToggle } from "@/components/ui/alert-toggle";
import type { Item, ItemList } from "@/types";

const GOOD_SAMPLE_COUNT = 3;

export function ItemsView() {
  const [data, setData] = useState<ItemList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const params = useSearchParams(); // ?add=passport: coming from a search that found nothing
  const [newName, setNewName] = useState(params.get("add")?.slice(0, 60) ?? "");
  const [adding, setAdding] = useState<string | null>(null); // item name whose photo panel is open

  const load = useCallback(async () => {
    try {
      setData(await api.listItems());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load items");
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  const startNew = (e: FormEvent) => {
    e.preventDefault();
    const name = newName.trim().toLowerCase();
    if (!name) return;
    setAdding(name);
    setNewName("");
  };

  const items = data?.items ?? [];
  // An item being enrolled for the first time has no card yet: show it anyway.
  const shown: Item[] = adding && !items.some((i) => i.name === adding) ? [{ name: adding, samples: [] }, ...items] : items;

  return (
    <>
      <PageHeader
        title="My items"
        description="Show Recall your own things, and every camera learns to tell them apart from others like them."
      />

      {error && <ErrorState message={error} onRetry={load} className="mb-6" />}
      {data && data.status !== "ready" && (
        <Card className="mb-6 p-4 text-sm text-muted">
          {data.status === "disabled"
            ? "Recognizing your own items is turned off on the Recall computer."
            : data.status === "error"
              ? "Recognizing your own items isn’t working. Restart Recall, then try again."
              : "Getting ready. The first time takes a few minutes…"}
        </Card>
      )}

      <Card className="mb-6 p-4">
        <form onSubmit={startNew} className="flex items-center gap-2.5">
          <div className="min-w-0 flex-1">
            <Input
              aria-label="New item"
              placeholder="Keys, wallet, AirPods…"
              value={newName}
              maxLength={60}
              onChange={(e) => setNewName(e.target.value)}
            />
          </div>
          <Button type="submit" variant="primary" icon={<Plus className="size-3.5" />} disabled={!newName.trim()}>
            Add
          </Button>
        </form>
        <p className="mt-3 px-1 text-xs text-subtle">
          Take {GOOD_SAMPLE_COUNT} to 5 photos of each, from different angles, with the item filling most of the picture.
        </p>
      </Card>

      {!data && !error && <LoadingState label="Loading items" />}
      {data && shown.length === 0 && (
        <Card>
          <EmptyState
            icon={<Sparkles className="size-4" />}
            title="No items yet"
            description="Start with what you lose most often."
          />
        </Card>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {shown.map((item) => (
          <ItemCard
            key={item.name}
            item={item}
            open={adding === item.name}
            onOpen={() => setAdding(item.name)}
            onClose={() => setAdding(null)}
            onChanged={load}
          />
        ))}
      </div>
    </>
  );
}

function ItemCard({
  item,
  open,
  onOpen,
  onClose,
  onChanged,
}: {
  item: Item;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const n = item.samples.length;

  const removeSample = async (id: string) => {
    await api.deleteItemSample(id).catch(() => undefined);
    await onChanged();
  };
  const removeItem = async () => {
    if (!window.confirm(`Forget "${item.name}"? Past memories keep their labels.`)) return;
    setBusy(true);
    await api.deleteItem(item.name).catch(() => undefined);
    setBusy(false);
    onClose();
    await onChanged();
  };

  return (
    <Card className="min-w-0 space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 truncate text-base font-semibold">{titleCase(item.name)}</h2>
        <Badge tone={n >= GOOD_SAMPLE_COUNT ? "success" : n > 0 ? "warning" : "neutral"}>
          {n} photo{n === 1 ? "" : "s"}
        </Badge>
        {n > 0 && n < GOOD_SAMPLE_COUNT && <span className="text-[12px] text-subtle">add {GOOD_SAMPLE_COUNT - n} more</span>}
        <div className="ml-auto flex gap-1">
          <AlertToggle name={item.name} compact />
          {!open && (
            <Button size="sm" icon={<ImagePlus className="size-3.5" />} onClick={onOpen}>
              Add photos
            </Button>
          )}
          {n > 0 && (
            <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={removeItem} disabled={busy} aria-label={`Delete ${item.name}`} />
          )}
        </div>
      </div>

      {n > 0 && (
        <div className="flex flex-wrap gap-2">
          {item.samples.map((s) => (
            <div key={s.id} className="group relative size-20 overflow-hidden rounded-xl bg-fill">
              {/* eslint-disable-next-line @next/next/no-img-element -- served by the API */}
              <img src={api.itemImageUrl(s.image_url)} alt={`${item.name} sample`} className="size-full object-cover" />
              {s.source === "correction" && (
                <span className="absolute bottom-0 left-0 right-0 bg-black/60 text-center text-[11px] text-white">from a fix</span>
              )}
              <button
                type="button"
                onClick={() => void removeSample(s.id)}
                className="absolute top-0 right-0 pt-1 pr-1 pb-3 pl-3 text-white transition focus:opacity-100 md:pointer-fine:opacity-0 md:group-hover:opacity-100"
                aria-label="Remove photo"
              >
                <span className="block rounded-full bg-black/60 p-1">
                  <X className="size-3" />
                </span>
              </button>
            </div>
          ))}
        </div>
      )}

      {open && <PhotoPanel name={item.name} onAdded={onChanged} onClose={onClose} onError={setError} />}
      {error && <p className="text-xs text-danger">{error}</p>}
    </Card>
  );
}

/** Take photos with the camera, or upload existing ones. */
function PhotoPanel({
  name,
  onAdded,
  onClose,
  onError,
}: {
  name: string;
  onAdded: () => Promise<void>;
  onClose: () => void;
  onError: (msg: string | null) => void;
}) {
  const { videoRef, status, error: cameraError, start, stop, capture } = useCamera();
  const [saving, setSaving] = useState(false);
  const [added, setAdded] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => stop(), [stop]);

  const save = async (blobs: Blob[]) => {
    setSaving(true);
    onError(null);
    try {
      for (const b of blobs) {
        await api.addItemPhoto(name, b);
        setAdded((n) => n + 1);
      }
      await onAdded();
    } catch (e) {
      onError(e instanceof Error ? e.message : "Could not add photo");
    } finally {
      setSaving(false);
    }
  };

  const takePhoto = async () => {
    try {
      await save([await capture(0.9, 1280)]);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Could not take the photo");
    }
  };

  return (
    <div className="space-y-3 rounded-2xl bg-fill p-3">
      {/* One video element throughout: the stream is attached before it is shown. (Not display: none, which iPhones refuse to play.) */}
      <div className={cn("relative overflow-hidden rounded-xl bg-black", status !== "active" && "pointer-events-none absolute! size-px opacity-0")}>
        <video ref={videoRef} playsInline muted className="max-h-[50dvh] w-full object-contain" />
        <div className="pointer-events-none absolute inset-[12%] rounded-xl border-2 border-dashed border-white/50" />
      </div>
      {cameraError && <p className="text-xs text-danger">{cameraError}</p>}

      <div className="flex flex-wrap items-center gap-2">
        {status === "active" ? (
          <Button
            size="sm"
            variant="primary"
            loading={saving}
            icon={<Camera className="size-3.5" />}
            onClick={() => void takePhoto()}
          >
            Take photo
          </Button>
        ) : (
          <Button size="sm" icon={<Camera className="size-3.5" />} onClick={() => void start("environment")}>
            Use camera
          </Button>
        )}
        <Button size="sm" icon={<ImagePlus className="size-3.5" />} onClick={() => fileRef.current?.click()} disabled={saving}>
          Upload photos
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length) void save(files);
          }}
        />
        {added > 0 && <span className="text-xs text-muted">{added} added</span>}
        <Button size="sm" variant="ghost" className="ml-auto" onClick={onClose}>
          Done
        </Button>
      </div>
      <p className="text-xs text-subtle">Fill the dashed box with the item. Vary the angle between photos.</p>
    </div>
  );
}
