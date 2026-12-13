"use client";

import { cameraName } from "@/lib/place";
import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { api } from "@/services/api";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import type { CameraInfo, Shelf, Zone } from "@/types";
import { LowLevel } from "./low-level";
import { ZonePicker } from "./zone-picker";

const MIN_SIDE = 0.03; // same limit as the backend

export function AddShelf({ shelves, onClose, onAdded }: { shelves: Shelf[]; onClose: () => void; onAdded: () => void }) {
  const [cameras, setCameras] = useState<CameraInfo[] | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [zone, setZone] = useState<Zone | null>(null);
  const [product, setProduct] = useState("");
  const [lowAt, setLowAt] = useState(30);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .listCameras()
      .then((r) => {
        if (!alive) return;
        const online = r.cameras.filter((c) => c.online);
        setCameras(online);
        setDeviceId(online[0]?.device_id ?? null);
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : "Could not load cameras"));
    return () => {
      alive = false;
    };
  }, []);

  const bigEnough = !!zone && zone.width >= MIN_SIDE && zone.height >= MIN_SIDE;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!deviceId || !zone || !bigEnough || !product.trim()) return;
    setSaving(true);
    setError(null);
    // Stock alerts are always on, so ask once, from this click.
    if ("Notification" in window && Notification.permission === "default") void Notification.requestPermission();
    try {
      await api.addShelf({ device_id: deviceId, product: product.trim(), zone, low_at: lowAt });
      onAdded();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the shelf");
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={onClose} title="Add shelf" className="md:max-w-2xl!">
      {!cameras && !error && <LoadingState label="Loading cameras" />}
      {cameras?.length === 0 && (
        <EmptyState
          title="No camera is online"
          description="Point a phone or camera at the shelf, fix it in place, and start it. Then come back here."
          action={
            <Link href="/cameras">
              <Button size="sm">Open cameras</Button>
            </Link>
          }
        />
      )}
      {error && <ErrorState message={error} className="m-5" />}
      {deviceId && cameras && (
        <form onSubmit={save} className="space-y-5 px-5 pb-6">
          {cameras.length > 1 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Camera">
              {cameras.map((c) => (
                <Button
                  key={c.device_id}
                  size="sm"
                  variant={c.device_id === deviceId ? "primary" : "secondary"}
                  aria-pressed={c.device_id === deviceId}
                  onClick={() => {
                    setDeviceId(c.device_id);
                    setZone(null);
                  }}
                >
                  {cameraName(c)}
                </Button>
              ))}
            </div>
          )}
          <ZonePicker
            key={deviceId}
            deviceId={deviceId}
            zone={zone}
            others={shelves.filter((s) => s.device_id === deviceId)}
            onChange={setZone}
          />
          <Input
            id="shelf-product"
            label="Product"
            placeholder="e.g. Oat milk 1 L"
            value={product}
            maxLength={80}
            onChange={(e) => setProduct(e.target.value)}
          />
          <LowLevel value={lowAt} onChange={setLowAt} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={saving} disabled={!bigEnough || !product.trim()}>
              Add shelf
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
