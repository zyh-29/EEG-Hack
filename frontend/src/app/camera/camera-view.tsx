"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { Aperture, Square } from "lucide-react";
import { useCamera } from "@/hooks/use-camera";
import { useHealth } from "@/hooks/use-health";
import { api } from "@/services/api";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { CameraView as Viewfinder } from "@/components/camera/camera-view";
import { CaptureResult } from "@/components/camera/capture-result";
import { loadIdentity } from "@/lib/camera-identity";
import type { CaptureResponse } from "@/types";

type UploadState =
  | { kind: "idle" }
  | { kind: "uploading" }
  | { kind: "done"; result: CaptureResponse }
  | { kind: "error"; message: string };

/** Save one picture by hand. Watching all the time is the station page's job. */
export function CameraView() {
  const camera = useCamera();
  const { health } = useHealth();
  const [location, setLocation] = useState("");
  const [label, setLabel] = useState("");
  const [demo, setDemo] = useState(false);
  const [upload, setUpload] = useState<UploadState>({ kind: "idle" });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is client-only
    setLocation(loadIdentity().location);
  }, []);

  const active = camera.status === "active";
  const capture = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!active || upload.kind === "uploading") return;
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
      setLabel("");
    } catch (err) {
      setUpload({ kind: "error", message: err instanceof Error ? err.message : "Could not save the picture" });
    }
  };

  return (
    <>
      <PageHeader
        back={{ href: "/more", label: "More" }}
        title="Take a picture"
        description="Save where something is right now."
        actions={
          active && (
            <Button size="sm" variant="ghost" icon={<Square className="size-3" />} onClick={camera.stop}>
              Stop camera
            </Button>
          )
        }
      />

      <div className="grid items-start gap-6 lg:grid-cols-[1.5fr_1fr]">
        <Card className="space-y-4 p-4">
          <Viewfinder videoRef={camera.videoRef} status={camera.status} error={camera.error} onStart={camera.start} />
          <form onSubmit={capture} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                id="location"
                label="Place"
                placeholder="Kitchen counter"
                value={location}
                maxLength={120}
                onChange={(e) => setLocation(e.target.value)}
              />
              <Input
                id="label"
                label="What is it? (optional)"
                placeholder="Wallet"
                value={label}
                maxLength={120}
                onChange={(e) => setLabel(e.target.value)}
                hint="Recall also looks for things by itself."
              />
            </div>
            {health?.vision_mode === "mock" && (
              <label className="flex items-center gap-2 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={demo}
                  onChange={(e) => setDemo(e.target.checked)}
                  className="size-5 accent-[var(--color-warning)]"
                />
                Add made-up example items (test mode)
              </label>
            )}
            <Button
              type="submit"
              variant="primary"
              className="w-full"
              disabled={!active}
              loading={upload.kind === "uploading"}
              icon={<Aperture className="size-4" />}
            >
              {upload.kind === "uploading" ? "Saving" : "Take picture"}
            </Button>
          </form>
          <p className="text-center text-xs text-subtle">
            To keep watching a place, <Link href="/station" className="text-accent">use this device as a camera</Link>.
          </p>
        </Card>

        <Card>
          <CardHeader title="Last picture" />
          <div className="p-4 pt-2">
            {upload.kind === "idle" && <EmptyState icon={<Aperture />} title="No picture yet" description="Start the camera, then take one." />}
            {upload.kind === "uploading" && <EmptyState icon={<Aperture className="animate-pulse" />} title="Saving the picture" />}
            {upload.kind === "error" && <ErrorState message={upload.message} onRetry={active ? () => void capture() : undefined} />}
            {upload.kind === "done" && <CaptureResult result={upload.result} />}
          </div>
        </Card>
      </div>
    </>
  );
}
