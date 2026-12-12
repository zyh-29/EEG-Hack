"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { EyeOff, History, MapPin, Route, Trash2 } from "lucide-react";
import { api } from "@/services/api";
import { formatFull } from "@/lib/format";
import { frameChanges } from "@/lib/frame-changes";
import { ChangeRow } from "@/components/camera/change-log";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState, LoadingState } from "@/components/ui/state";
import type { Frame, ObjectHistory, Observation } from "@/types";
import { AnnotatedImage, type Annotation } from "./annotated-image";
import { ObservationList } from "./observation-list";
import { FixLabel } from "./fix-label";

function annotationsFor(observations: Observation[], highlightId?: string): Annotation[] {
  return observations
    .filter((o) => o.bounding_box)
    .map((o) => ({
      id: o.id,
      label: o.object_name ?? "object",
      box: o.bounding_box!,
      highlight: o.object_id === highlightId,
      demo: o.source === "mock_demo",
    }));
}

function HistoryPanel({ objectId }: { objectId: string }) {
  const [data, setData] = useState<{ id: string; history: ObjectHistory } | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getObjectHistory(objectId)
      .then((history) => !cancelled && setData({ id: objectId, history }))
      .catch((e: Error) => !cancelled && setError({ id: objectId, message: e.message }));
    return () => {
      cancelled = true;
    };
  }, [objectId]);

  if (error?.id === objectId) return <ErrorState message={error.message} />;
  if (data?.id !== objectId) return <LoadingState label="Loading history" className="py-6" />;
  const { history } = data;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3 text-xs text-subtle">
        <p>
          {history.observations.length} sighting{history.observations.length === 1 ? "" : "s"} of{" "}
          <span className="text-muted">{history.object.name}</span>, newest first
        </p>
        <Link
          href={`/journey?item=${objectId}`}
          className="flex shrink-0 items-center gap-1.5 text-muted transition-colors hover:text-fg"
        >
          <Route className="size-3.5" /> See its journey
        </Link>
      </div>
      <ObservationList observations={[...history.observations].reverse()} />
    </div>
  );
}

export function MemoryDetail({
  frame,
  onClose,
  onDeleted,
  onUpdated,
}: {
  frame: Frame | null;
  onClose: () => void;
  onDeleted: (id: string) => void;
  /** Called with the re-fetched frame after a label fix. */
  onUpdated?: (frame: Frame) => void;
}) {
  const [selectedObject, setSelectedObject] = useState<string | undefined>();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectedObservation = frame?.observations.find((o) => o.object_id === selectedObject);

  const close = () => {
    setSelectedObject(undefined);
    setConfirming(false);
    setError(null);
    onClose();
  };

  const remove = async () => {
    if (!frame) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteMemory(frame.id);
      onDeleted(frame.id);
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Dialog open={frame !== null} onClose={close} title="Memory" className="max-w-3xl">
      {frame && (
        <div className="max-h-[80dvh] space-y-5 overflow-y-auto p-5">
          <AnnotatedImage
            src={frame.image_url}
            alt="Captured frame"
            aspect={frame.width / frame.height}
            annotations={annotationsFor(frame.observations, selectedObject)}
          />

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-subtle">
            <span className="font-mono">{formatFull(frame.captured_at)}</span>
            {frame.location_name && (
              <span className="flex items-center gap-1">
                <MapPin className="size-3" /> {frame.location_name}
              </span>
            )}
            <span className="font-mono">
              {frame.width}×{frame.height}
            </span>
            {frameChanges(frame).peopleBlurred > 0 && (
              <span className="flex items-center gap-1">
                <EyeOff className="size-3" /> {frameChanges(frame).peopleBlurred} person(s) blurred
              </span>
            )}
          </div>

          {frameChanges(frame).changes.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-xs font-medium tracking-wide text-muted uppercase">What changed</h3>
              <ul className="space-y-2">
                {frameChanges(frame).changes.map((c, i) => (
                  <ChangeRow key={`${c.object_name}-${i}`} change={c} />
                ))}
              </ul>
            </section>
          )}

          <section className="space-y-2">
            <h3 className="text-xs font-medium tracking-wide text-muted uppercase">Observations</h3>
            {frame.observations.length ? (
              <ObservationList
                observations={frame.observations}
                selectedId={frame.observations.find((o) => o.object_id === selectedObject)?.id}
                onSelect={(o) => setSelectedObject(o.object_id)}
              />
            ) : (
              <p className="text-xs text-subtle">
                No objects were recorded for this frame. In mock mode, only manual labels are stored.
              </p>
            )}
          </section>

          {selectedObservation && onUpdated && (
            <FixLabel
              key={selectedObservation.id}
              observation={selectedObservation}
              onFixed={async () => {
                const fresh = await api.getMemory(frame.id);
                const relabeled = fresh.observations.find((o) => o.id === selectedObservation.id);
                setSelectedObject(relabeled?.object_id);
                onUpdated(fresh);
              }}
            />
          )}

          {selectedObject && (
            <section className="space-y-2 border-t border-border pt-4">
              <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted uppercase">
                <History className="size-3.5" /> Object history
              </h3>
              <HistoryPanel objectId={selectedObject} />
            </section>
          )}

          {error && <ErrorState message={error} />}

          <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
            {confirming ? (
              <>
                <span className="mr-auto text-xs text-muted">
                  Delete this image and its observations permanently?
                </span>
                <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={deleting}>
                  Cancel
                </Button>
                <Button size="sm" variant="danger" loading={deleting} onClick={remove}>
                  Delete
                </Button>
              </>
            ) : (
              <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={() => setConfirming(true)}>
                Delete memory
              </Button>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
