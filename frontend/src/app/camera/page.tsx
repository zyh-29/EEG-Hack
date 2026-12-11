"use client";

import { useState, type FormEvent } from "react";
import { Aperture, Square } from "lucide-react";
import { useCamera } from "@/hooks/use-camera";
import { api } from "@/services/api";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { CameraView } from "@/components/camera/camera-view";
import { CaptureResult } from "@/components/camera/capture-result";
import type { CaptureResponse } from "@/types";

type UploadState =
  | { kind: "idle" }
  | { kind: "uploading" }
  | { kind: "done"; result: CaptureResponse }
  | { kind: "error"; message: string };

export default function CameraPage() {
  const camera = useCamera();
  const [location, setLocation] = useState("");
  const [label, setLabel] = useState("");
  const [demo, setDemo] = useState(false);
  const [upload, setUpload] = useState<UploadState>({ kind: "idle" });

  const capture = async (e?: FormEvent) => {
    e?.preventDefault();
    if (camera.status !== "active" || upload.kind === "uploading") return;
    setUpload({ kind: "uploading" });
    try {
      const image = await camera.capture();
      const result = await api.capture({
        image,
        filename: `capture-${Date.now()}.jpg`,
        locationName: location,
        objectLabel: label,
        includeDemoDetections: demo,
      });
      setUpload({ kind: "done", result });
      setLabel(""); // location usually stays the same between captures
    } catch (err) {
      setUpload({ kind: "error", message: err instanceof Error ? err.message : "Upload failed" });
    }
  };

  const active = camera.status === "active";

  return (
    <>
      <PageHeader
        title="Camera"
        description="Capture a frame to add it to memory. Frames are only sent when you press Capture."
        actions={
          active && (
            <Button size="sm" variant="ghost" icon={<Square className="size-3" />} onClick={camera.stop}>
              Stop camera
            </Button>
          )
        }
      />

      <div className="grid gap-6 lg:grid-cols-[1.5fr_1fr]">
        <Card className="p-4">
          <CameraView
            videoRef={camera.videoRef}
            status={camera.status}
            error={camera.error}
            onStart={camera.start}
          />

          <form onSubmit={capture} className="mt-4 space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                id="location"
                label="Location"
                placeholder="e.g. Desk, Kitchen counter"
                value={location}
                maxLength={120}
                onChange={(e) => setLocation(e.target.value)}
              />
              <Input
                id="label"
                label="Object label (manual)"
                placeholder="e.g. wallet"
                value={label}
                maxLength={120}
                onChange={(e) => setLabel(e.target.value)}
                hint="Stored as a manual observation so it's searchable without AI."
              />
            </div>
            <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
              <label className="flex items-center gap-2 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={demo}
                  onChange={(e) => setDemo(e.target.checked)}
                  className="size-3.5 accent-[var(--color-warning)]"
                />
                Add demo detections (canned mock data, not real analysis)
              </label>
              <Button
                type="submit"
                variant="primary"
                disabled={!active}
                loading={upload.kind === "uploading"}
                icon={<Aperture className="size-4" />}
              >
                {upload.kind === "uploading" ? "Uploading" : "Capture frame"}
              </Button>
            </div>
          </form>
        </Card>

        <Card>
          <CardHeader title="Last capture" description="Preview, upload status and detected objects" />
          <div className="p-4">
            {upload.kind === "idle" && (
              <EmptyState
                icon={<Aperture className="size-4" />}
                title="No capture yet"
                description="Start the camera, add a label and location, then capture a frame."
              />
            )}
            {upload.kind === "uploading" && (
              <EmptyState icon={<Aperture className="size-4 animate-pulse" />} title="Uploading frame" />
            )}
            {upload.kind === "error" && <ErrorState message={upload.message} onRetry={active ? capture : undefined} />}
            {upload.kind === "done" && <CaptureResult result={upload.result} />}
          </div>
        </Card>
      </div>
    </>
  );
}
